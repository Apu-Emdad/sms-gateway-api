import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '@app/infra/prisma/prisma.module.js';
import { RedisModule } from '@app/infra/redis/redis.module.js';
import { CarrierClient } from './carrier.client.js';
import { OutcomeService } from './outcome.service.js';
import { QueueService } from './queue.service.js';
import { RateLimiterService } from './rate-limiter.service.js';
import { WebhookService } from './webhook.service.js';
import { validateWorkerEnv } from './worker.env.js';
import { WorkerService } from './worker.service.js';

// Root module of the worker app: no HTTP, only the database, Redis and the carrier.
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateWorkerEnv,
    }),
    PrismaModule,
    RedisModule,
  ],
  providers: [
    QueueService,
    RateLimiterService,
    CarrierClient,
    OutcomeService,
    WorkerService,
    WebhookService,
  ],
})
export class WorkerModule {}
