import { Global, Module } from '@nestjs/common';
import { RedisService } from './redis.service.js';
import { StatusPublisher } from './status-publisher.service.js';

@Global()
@Module({
  providers: [RedisService, StatusPublisher],
  exports: [RedisService, StatusPublisher],
})
export class RedisModule {}
