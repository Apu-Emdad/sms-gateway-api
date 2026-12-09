import { Injectable } from '@nestjs/common';
import type { Result } from '@app/common/interfaces/result.interface.js';
import { DLR_TO_MESSAGE_STATUS } from '@app/common/utils/sms/dlr-status.js';
import { createWebhookOutbox } from '@app/common/utils/webhook-outbox.js';
import { PrismaService } from '@app/infra/prisma/prisma.service.js';
import { StatusPublisher } from '@app/infra/redis/status-publisher.service.js';
import type { DlrDto } from './dlr.dto.js';

/**
 * Applies delivery receipts
 *
 * A DLR moves a SUBMITTED message to its final status: DELIVERED, UNDELIVERED or
 * EXPIRED. Final statuses never change again, so a duplicate or late DLR does
 * nothing. No refund: the carrier took the message, so it was charged rightly.
 */
@Injectable()
export class DlrService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly statusPublisher: StatusPublisher,
  ) {}

  async receive(dto: DlrDto): Promise<Result> {
    const status = DLR_TO_MESSAGE_STATUS[dto.status];
    const carrierTimestamp = new Date(dto.timestamp);

    const outcome = await this.prisma.$transaction(async (tx) => {
      /**
       * The worker takes the same lock while it saves the carrier_id and looks for
       * pending DLRs. So this DLR either finds the carrier_id here, or is stored
       * and then seen by the worker; never neither.
       */
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${dto.carrier_id}))`;

      // 1. SUBMITTED -> final; only a SUBMITTED message moves, so status only goes forward
      const message = await tx.message.findUnique({
        where: { carrierId: dto.carrier_id },
        select: {
          id: true,
          uid: true,
          tenantId: true,
          toNumber: true,
          text: true,
        },
      });

      if (message) {
        const { count } = await tx.message.updateMany({
          where: { id: message.id, status: 'SUBMITTED' },
          data: { status, completedAt: carrierTimestamp },
        });
        // Already final: a duplicate or a late DLR
        if (count === 0) return { kind: 'ignored' as const };

        await tx.messageEvent.create({
          data: { messageId: message.id, status, note: `DLR ${dto.status}` },
        });

        await createWebhookOutbox(tx, message.id);
        return { kind: 'applied' as const, message };
      }

      // 2. No message has this carrier_id yet: the submit response is still on its way
      await tx.pendingDlr.create({
        data: {
          carrierId: dto.carrier_id,
          status: dto.status,
          carrierTimestamp,
        },
      });
      return { kind: 'pending' as const };
    });

    // Live stream, after the commit
    if (outcome.kind === 'applied') {
      this.statusPublisher.publish([
        {
          tenantId: outcome.message.tenantId,
          uid: outcome.message.uid,
          to: outcome.message.toNumber,
          text: outcome.message.text,
          status,
        },
      ]);
    }

    const messages = {
      applied: 'DLR applied',
      ignored: 'DLR ignored: the message already has a final status',
      pending: 'DLR stored until the submit response arrives',
    };
    return { status: 200, message: messages[outcome.kind] };
  }
}
