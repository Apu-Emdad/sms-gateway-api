import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DLR_TO_MESSAGE_STATUS } from '@app/common/utils/sms/dlr-status.js';
import { createWebhookOutbox } from '@app/common/utils/webhook-outbox.js';
import type { Prisma } from '@app/infra/generated/prisma/client.js';
import type { MessageStatus } from '@app/infra/generated/prisma/enums.js';
import { PrismaService } from '@app/infra/prisma/prisma.service.js';
import { StatusPublisher } from '@app/infra/redis/status-publisher.service.js';
import type { CarrierOutput } from './carrier.client.js';
import type { ClaimedMessage } from './queue.service.js';
import type { WorkerEnv } from './worker.env.js';

// Statuses a message may still leave through the worker; anything else is past it
const IN_QUEUE = ['ACCEPTED', 'QUEUED'] as const;

/**
 * Saves the result of a submit
 *
 * Every change is one transaction and only applies while the message is still
 * ACCEPTED or QUEUED, so a status never moves back and nothing happens twice.
 */
@Injectable()
export class OutcomeService {
  private readonly logger = new Logger(OutcomeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<WorkerEnv, true>,
    private readonly statusPublisher: StatusPublisher,
  ) {}

  async apply(message: ClaimedMessage, output: CarrierOutput): Promise<void> {
    switch (output.kind) {
      case 'accepted':
        return this.markSubmitted(message, output.carrierId);

      case 'rejected':
        return this.fail(message, output.reason);

      case 'retry': {
        const maxAttempts = this.config.get('WORKER_MAX_ATTEMPTS', {
          infer: true,
        });

        if (message.attempts >= maxAttempts) {
          return this.fail(
            message,
            `${output.reason}; no retries left after ${message.attempts} attempts`,
          );
        }

        return this.scheduleRetry(message, output.reason);
      }
    }
  }

  /**
   * SUBMITTED with the carrier_id, then any DLR that arrived before it.
   *
   * The advisory lock on the carrier_id is also taken by the DLR endpoint before it
   * stores a pending DLR, so a DLR that arrives right now is either seen here or
   * finds the carrier_id saved, never neither.
   */
  async markSubmitted(message: ClaimedMessage, carrierId: string) {
    const changed = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.message.updateMany({
        where: { id: message.id, status: { in: [...IN_QUEUE] } },
        data: {
          status: 'SUBMITTED',
          carrierId,
          submittedAt: new Date(),
          lockedUntil: null,
          lastError: null,
        },
      });
      // Already past the queue, e.g. a slot whose lease ran out submitted it too
      if (count === 0) return [];

      await tx.messageEvent.create({
        data: {
          messageId: message.id,
          status: 'SUBMITTED',
          note: `carrier_id ${carrierId}`,
        },
      });

      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${carrierId}))`;

      const dlrStatus = await this.applyPendingDlr(tx, message.id, carrierId);
      return dlrStatus
        ? (['SUBMITTED', dlrStatus] as const)
        : (['SUBMITTED'] as const);
    });
    this.publish(message, changed);
  }

  // A DLR stored before the carrier_id was known: apply the first one, drop them all
  private async applyPendingDlr(
    tx: Prisma.TransactionClient,
    messageId: bigint,
    carrierId: string,
  ): Promise<MessageStatus | null> {
    const pending = await tx.pendingDlr.findFirst({
      where: { carrierId },
      orderBy: { createdAt: 'asc' },
    });
    if (!pending) return null;

    const status = DLR_TO_MESSAGE_STATUS[pending.status];
    await tx.message.update({
      where: { id: messageId },
      data: { status, completedAt: pending.carrierTimestamp },
    });

    await tx.messageEvent.create({
      data: {
        messageId,
        status,
        note: `DLR ${pending.status}, arrived before the submit response`,
      },
    });

    await tx.pendingDlr.deleteMany({ where: { carrierId } });

    await createWebhookOutbox(tx, messageId);

    return status;
  }

  // QUEUED again, due after a backoff that doubles with each attempt
  async scheduleRetry(message: ClaimedMessage, reason: string) {
    const delayMs = backoffMs(message.attempts);
    const changed = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.message.updateMany({
        where: { id: message.id, status: { in: [...IN_QUEUE] } },
        data: {
          status: 'QUEUED',
          nextAttemptAt: new Date(Date.now() + delayMs),
          lockedUntil: null,
          lastError: reason,
        },
      });
      if (count === 0) return false;

      await tx.messageEvent.create({
        data: {
          messageId: message.id,
          status: 'QUEUED',
          note: `attempt ${message.attempts} failed: ${reason}; next try in ${Math.round(delayMs / 1000)} s`,
        },
      });
      return true;
    });
    if (changed) this.publish(message, ['QUEUED']);
    this.logger.log(
      `Message UID -${message.uid} retry in ${delayMs} ms (attempt ${message.attempts}: ${reason})`,
    );
  }

  /**
   * FAILED and refunded: the carrier never accepted the message.
   * The unique (message_id, type) index on the ledger makes a second refund impossible.
   */
  async fail(message: ClaimedMessage, reason: string) {
    const changed = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.message.updateMany({
        where: { id: message.id, status: { in: [...IN_QUEUE] } },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          lockedUntil: null,
          lastError: reason,
        },
      });
      if (count === 0) return false;

      await tx.ledgerEntry.create({
        data: {
          tenantId: message.tenantId,
          messageId: message.id,
          type: 'REFUND',
          amount: -message.price,
        },
      });
      await tx.tenant.update({
        where: { id: message.tenantId },
        data: { balance: { increment: message.price } },
      });
      await tx.messageEvent.create({
        data: {
          messageId: message.id,
          status: 'FAILED',
          note: `${reason}; refunded ${message.price}`,
        },
      });
      await createWebhookOutbox(tx, message.id);
      return true;
    });
    if (changed) this.publish(message, ['FAILED']);
    this.logger.warn(`${message.uid} failed and refunded: ${reason}`);
  }

  // Live stream, after the commit
  private publish(message: ClaimedMessage, statuses: readonly MessageStatus[]) {
    this.statusPublisher.publish(
      statuses.map((status) => ({
        tenantId: message.tenantId,
        uid: message.uid,
        to: message.toNumber,
        text: message.text,
        status,
      })),
    );
  }
}

// 1 s, 2 s, 4 s ... up to 30 s, give or take 20%, so retries do not all land together
export function backoffMs(attempt: number): number {
  const base = Math.min(1000 * 2 ** (attempt - 1), 30_000);
  return Math.round(base * (0.8 + Math.random() * 0.4));
}
