import { setTimeout as sleep } from 'node:timers/promises';
import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { backoffMs } from '@app/common/utils/backoff.js';
import { PrismaService } from '@app/infra/prisma/prisma.service.js';
import type { WorkerEnv } from './worker.env.js';
import { errorText } from '@app/common/utils/error-text.js';

// a webhook a slot has claimed
interface ClaimedWebhook {
  id: bigint;
  url: string;
  payload: unknown;
  attempts: number;
}

@Injectable()
export class WebhookService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(WebhookService.name);
  private running = false;
  private slots: Promise<void>[] = [];
  // last tenant served, for the round robin
  private lastTenantId = 0n;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<WorkerEnv, true>,
  ) {}

  onApplicationBootstrap() {
    const concurrency = this.config.get('WEBHOOK_CONCURRENCY', { infer: true });
    this.running = true;
    this.slots = Array.from({ length: concurrency }, () => this.runSlot());
  }

  // lets every slot finish the webhook it holds
  async onApplicationShutdown() {
    this.running = false;
    await Promise.all(this.slots);
  }

  // one webhook from claim to saved result; false when nothing was due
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
        // the lease runs out and the webhook is claimed again; keep the slot alive
        this.logger.error('Webhook slot error', errorText(error, true));
        await sleep(pollMs);
      }
    }
  }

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
        // every status is an answer, not an error
        validateStatus: () => true,
        // a redirect is not a success; the tenant should fix its URL
        maxRedirects: 0,
        // aborts after the whole time, not only when the connection goes quiet
        signal: AbortSignal.timeout(timeoutMs),
      });
      return res.status >= 200 && res.status < 300
        ? null
        : `HTTP ${res.status}`;
    } catch (error) {
      if (axios.isCancel(error)) return `timeout after ${timeoutMs} ms`;
      return `network error: ${errorText(error)}`;
    }
  }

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

    const delayMs = backoffMs(webhook.attempts, 300_000);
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
