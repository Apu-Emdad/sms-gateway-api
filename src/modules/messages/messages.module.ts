import { Module } from '@nestjs/common';
import { IdempotencyService } from './idempotency.service.js';
import { MessagesController } from './messages.controller.js';
import { MessagesService } from './messages.service.js';

@Module({
  controllers: [MessagesController],
  providers: [MessagesService, IdempotencyService],
})
export class MessagesModule {}
