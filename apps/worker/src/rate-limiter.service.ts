import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '@app/infra/redis/redis.service.js';
import type { WorkerEnv } from './worker.env.js';

const KEY = 'carrier:next-submit-at';

const RESERVE_SLOT = `
local interval = tonumber(ARGV[1])
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000000 + tonumber(time[2])
local nextFree = tonumber(redis.call('GET', KEYS[1]) or '0')
local slot = math.max(now, nextFree)
redis.call('SET', KEYS[1], string.format('%.0f', slot + interval), 'PX', 60000)
return slot - now
`;

@Injectable()
export class RateLimiterService {
  private readonly intervalMicros: number;

  constructor(
    private readonly redis: RedisService,
    config: ConfigService<WorkerEnv, true>,
  ) {
    const perSecond = config.get('WORKER_RATE_LIMIT_PER_SECOND', {
      infer: true,
    });
    this.intervalMicros = Math.ceil(1_000_000 / perSecond);
  }

  // resolves at this caller's reserved submit time
  async waitForSlot(): Promise<void> {
    const waitMicros = Number(
      await this.redis.eval(RESERVE_SLOT, 1, KEY, this.intervalMicros),
    );
    if (waitMicros > 0) await sleep(waitMicros / 1000);
  }
}
