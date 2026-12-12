import { Injectable, Logger } from '@nestjs/common';
import type { MessageStatus } from '../generated/prisma/enums.js';
import { MESSAGE_STATUS_CHANNEL } from './channels.js';
import { RedisService } from './redis.service.js';
import { errorText } from '@app/common/utils/error-text.js';

// one status change, as published on MESSAGE_STATUS_CHANNEL
export interface StatusChange {
  // internal tenant id, so the stream sends it only to that tenant; never sent to clients
  tenantId: string;
  // the message uid, the id clients know
  uid: string;
  // destination and text, so the dashboard's live feed can show the message
  to: string;
  text: string;
  status: MessageStatus;
  at: string;
}

@Injectable()
export class StatusPublisher {
  private readonly logger = new Logger(StatusPublisher.name);

  constructor(private readonly redis: RedisService) {}

  publish(
    changes: {
      tenantId: bigint;
      uid: string;
      to: string;
      text: string;
      status: MessageStatus;
    }[],
  ): void {
    if (changes.length === 0) return;

    const at = new Date().toISOString();
    const pipeline = this.redis.pipeline();
    for (const change of changes) {
      const event: StatusChange = {
        tenantId: change.tenantId.toString(),
        uid: change.uid,
        to: change.to,
        text: change.text,
        status: change.status,
        at,
      };
      pipeline.publish(MESSAGE_STATUS_CHANNEL, JSON.stringify(event));
    }
    pipeline.exec().catch((error: unknown) => {
      this.logger.warn(`Could not publish status changes: ${errorText(error)}`);
    });
  }
}
