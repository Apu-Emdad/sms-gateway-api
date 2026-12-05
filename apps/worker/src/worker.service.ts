import { setTimeout as sleep } from 'node:timers/promises';
import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { NEW_MESSAGES_CHANNEL } from '@app/infra/redis/channels.js';
import { RedisService } from '@app/infra/redis/redis.service.js';
import { CarrierClient } from './carrier.client.js';
import { OutcomeService } from './outcome.service.js';
import { QueueService } from './queue.service.js';
import { RateLimiterService } from './rate-limiter.service.js';
import type { WorkerEnv } from './worker.env.js';

// How long a waiting slot sleeps if no wake-up comes; only a safety net
const IDLE_SLOT_WAIT_MS = 60_000;

/**
 * Slot loops
 *
 * WORKER_CONCURRENCY loops run side by side in this process. Each one claims a
 * message, waits for its submit time, submits it and saves the outcome, then
 * starts again. Most of a submit is waiting on the network, so one process can
 * keep many submits in flight.
 *
 * When the queue is empty, only slot 0 polls (every WORKER_POLL_MS, to catch
 * retries and expired leases). The others wait for a wake-up: the send API's Redis
 * message, or a slot that found work after waiting.
 */
@Injectable()
export class WorkerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(WorkerService.name);
  private running = false;
  private slots: Promise<void>[] = [];
  private subscriber?: Redis;
  // Aborting it wakes every waiting slot at once; a new one is made each time
  private wakeUp = new AbortController();

  constructor(
    private readonly queue: QueueService,
    private readonly rateLimiter: RateLimiterService,
    private readonly carrier: CarrierClient,
    private readonly outcomes: OutcomeService,
    private readonly redis: RedisService,
    private readonly config: ConfigService<WorkerEnv, true>,
  ) {}

  async onApplicationBootstrap() {
    const concurrency = this.config.get('WORKER_CONCURRENCY', { infer: true });
    this.running = true;
    this.slots = Array.from({ length: concurrency }, (_, index) =>
      this.runSlot(index === 0),
    );

    await this.subscribe();

    this.logger.log(
      `Worker started: ${concurrency} slots, ${this.config.get('WORKER_RATE_LIMIT_PER_SECOND', { infer: true })} submits/s, carrier ${this.config.get('CARRIER_URL', { infer: true })}`,
    );
  }

  // Lets every slot finish the message it holds; nothing new is claimed
  async onApplicationShutdown() {
    this.running = false;
    this.wakeAll();
    await Promise.all(this.slots);
    await this.subscriber?.quit();
    this.logger.log('Worker stopped');
  }

  // One message from claim to saved outcome; false when nothing was due
  async processNext(): Promise<boolean> {
    const message = await this.queue.claimNext();
    if (!message) return false;

    await this.rateLimiter.waitForSlot();
    const outcome = await this.carrier.submit(message);
    await this.outcomes.apply(message, outcome);
    return true;
  }

  /**
   * Listens for the send API's "new messages" signal on its own Redis connection
   * (a subscribed connection can't run other commands). If Redis is down, the
   * worker still runs on slot 0's polling.
   */
  private async subscribe() {
    try {
      this.subscriber = this.redis.duplicate();
      this.subscriber.on('message', () => this.wakeAll());
      await this.subscriber.subscribe(NEW_MESSAGES_CHANNEL);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`No wake-ups from Redis, polling only: ${reason}`);
    }
  }

  private wakeAll() {
    this.wakeUp.abort();
    this.wakeUp = new AbortController();
  }

  // Sleeps until the time is up or a wake-up comes, whichever is first
  private async waitForWork(ms: number) {
    await sleep(ms, undefined, { signal: this.wakeUp.signal }).catch(
      () => undefined,
    );
  }

  private async runSlot(isPoller: boolean): Promise<void> {
    const pollMs = this.config.get('WORKER_POLL_MS', { infer: true });
    let waited = false;
    while (this.running) {
      try {
        const worked = await this.processNext();
        if (worked) {
          // The first find after waiting: the queue has work, so wake the rest
          if (waited) this.wakeAll();
          waited = false;
          continue;
        }
        waited = true;
        await this.waitForWork(isPoller ? pollMs : IDLE_SLOT_WAIT_MS);
      } catch (error) {
        // The lease runs out and the message is claimed again; keep the slot alive
        this.logger.error(
          'Slot error',
          error instanceof Error ? error.stack : String(error),
        );
        await sleep(pollMs);
      }
    }
  }
}
