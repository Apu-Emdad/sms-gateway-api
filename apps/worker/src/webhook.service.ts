import { setTimeout as sleep } from 'node:timers/promises';
import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { PrismaService } from '@app/infra/prisma/prisma.service.js';
import type { WorkerEnv } from './worker.env.js';

// A webhook a slot has claimed
interface ClaimedWebhook {
  id: bigint;
  url: string;
  payload: unknown;
  attempts: number;
}

/**
 * Webhook loop
 *
 * Sends the webhook_deliveries outbox to the tenants' callback URLs. It has its own
 * WEBHOOK_CONCURRENCY slots, apart from the submit slots, so a slow or broken tenant
 * endpoint only ever holds webhook slots and never slows down sending.
 *
 * Tenants take turns, like the submit queue, so one tenant's broken endpoint with a
 * big backlog does not delay another tenant's webhooks either.
 */
@Injectable()
export class WebhookService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(WebhookService.name);
  private running = false;
  private slots: Promise<void>[] = [];
  // Last tenant served, for the round robin
  private lastTenantId = 0n;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<WorkerEnv, true>,
  ) {}

  onApplicationBootstrap() {
    const concurrency = this.config.get('WEBHOOK_CONCURRENCY', { infer: true });
    this.running = true;
    this.slots = Array.from({ length: concurrency }, () => this.runSlot());
    this.logger.log(`Webhook loop started: ${concurrency} slots`);
  }

  // Lets every slot finish the webhook it holds
  async onApplicationShutdown() {
    this.running = false;
    await Promise.all(this.slots);
  }

  // One webhook from claim to saved result; false when nothing was due
  async processNext(): Promise<boolean> {
    const webhook = await this.claimNext();
    if (!webhook) return false;

    const error = await this.post(webhook);
    await this.saveResult(webhook, error);
    return true;
  }

  private async runSlot(): Promise<void> {
    const pollMs = this.config.get('WEBHOOK_POLL_MS', { infer: true });
    while (this.running) {
      try {
        if (!(await this.processNext())) await sleep(pollMs);
      } catch (error) {
        // The lease runs out and the webhook is claimed again; keep the slot alive
        this.logger.error(
          'Webhook slot error',
          error instanceof Error ? error.stack : String(error),
        );
        await sleep(pollMs);
      }
    }
  }

  /**
   * Claims the next due webhook, taking tenants in turn.
   *
   * Claiming moves next_attempt_at past the request timeout: that is the lease. If
   * the worker dies mid-request, the webhook becomes due again by itself.
   */
  private async claimNext(): Promise<ClaimedWebhook | null> {
    const tenants = await this.prisma.$queryRaw<{ tenantId: bigint }[]>`
      SELECT tenant_id AS "tenantId" FROM webhook_deliveries
      WHERE status = 'PENDING' AND next_attempt_at <= now()
      GROUP BY tenant_id
      ORDER BY tenant_id <= ${this.lastTenantId}, tenant_id`;

    const leaseMs =
      this.config.get('WEBHOOK_TIMEOUT_MS', { infer: true }) + 10_000;

    for (const { tenantId } of tenants) {
      const rows = await this.prisma.$queryRaw<ClaimedWebhook[]>`
        UPDATE webhook_deliveries w
        SET next_attempt_at = now() + ${leaseMs} * interval '1 millisecond',
            attempts = w.attempts + 1,
            updated_at = now()
        WHERE w.id = (
          SELECT id FROM webhook_deliveries
          WHERE tenant_id = ${tenantId}
            AND status = 'PENDING'
            AND next_attempt_at <= now()
          ORDER BY next_attempt_at, id
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        RETURNING w.id, w.url, w.payload, w.attempts`;
      if (rows[0]) {
        this.lastTenantId = tenantId;
        return rows[0];
      }
    }

    return null;
  }

  // POSTs the payload; returns null on a 2xx, otherwise what went wrong
  private async post(webhook: ClaimedWebhook): Promise<string | null> {
    const timeoutMs = this.config.get('WEBHOOK_TIMEOUT_MS', { infer: true });
    try {
      const res = await axios.post(webhook.url, webhook.payload, {
        // Every status is an answer, not an error
        validateStatus: () => true,
        // A redirect is not a success; the tenant should fix its URL
        maxRedirects: 0,
        // Aborts after the whole time, not only when the connection goes quiet
        signal: AbortSignal.timeout(timeoutMs),
      });
      return res.status >= 200 && res.status < 300
        ? null
        : `HTTP ${res.status}`;
    } catch (error) {
      if (axios.isCancel(error)) return `timeout after ${timeoutMs} ms`;
      return `network error: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  /**
   * DELIVERED, or due again after a backoff, or FAILED after the last attempt.
   * Only applies if this slot still holds the claim (same attempts, still PENDING).
   */
  private async saveResult(webhook: ClaimedWebhook, error: string | null) {
    const claimed = {
      id: webhook.id,
      status: 'PENDING' as const,
      attempts: webhook.attempts,
    };

    if (error === null) {
      await this.prisma.webhookDelivery.updateMany({
        where: claimed,
        data: { status: 'DELIVERED', lastError: null },
      });
      return;
    }

    const maxAttempts = this.config.get('WEBHOOK_MAX_ATTEMPTS', {
      infer: true,
    });
    if (webhook.attempts >= maxAttempts) {
      await this.prisma.webhookDelivery.updateMany({
        where: claimed,
        data: { status: 'FAILED', lastError: error },
      });
      this.logger.warn(
        `Webhook ${webhook.id} failed after ${webhook.attempts} attempts: ${error}`,
      );
      return;
    }

    const delayMs = webhookBackoffMs(webhook.attempts);
    await this.prisma.webhookDelivery.updateMany({
      where: claimed,
      data: {
        nextAttemptAt: new Date(Date.now() + delayMs),
        lastError: error,
      },
    });
    this.logger.log(
      `Webhook ${webhook.id} retry in ${delayMs} ms (attempt ${webhook.attempts}: ${error})`,
    );
  }
}

// 1 s, 2 s, 4 s ... up to 5 minutes, give or take 20%
export function webhookBackoffMs(attempt: number): number {
  const base = Math.min(1000 * 2 ** (attempt - 1), 300_000);
  return Math.round(base * (0.8 + Math.random() * 0.4));
}
