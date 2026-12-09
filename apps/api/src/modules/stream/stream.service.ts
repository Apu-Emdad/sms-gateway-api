import {
  Injectable,
  Logger,
  type MessageEvent,
  OnModuleDestroy,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import {
  defer,
  filter,
  interval,
  map,
  merge,
  type Observable,
  of,
  Subject,
  switchMap,
  takeUntil,
} from 'rxjs';
import type { Tenant } from '@app/infra/generated/prisma/client.js';
import { MESSAGE_STATUS_CHANNEL } from '@app/infra/redis/channels.js';
import { RedisService } from '@app/infra/redis/redis.service.js';
import type { StatusChange } from '@app/infra/redis/status-publisher.service.js';

// Keep-alive event, so proxies do not close a quiet stream
const PING_MS = 250_000;

/**
 * Live status changes
 *
 * One Redis subscriber for the whole API process, opened on the first stream.
 * Every change goes into one Subject; each open stream takes only its tenant's.
 * So many open dashboards still use one Redis connection.
 */
@Injectable()
export class StreamService implements OnModuleDestroy {
  private readonly logger = new Logger(StreamService.name);
  private readonly changes = new Subject<StatusChange>();
  private readonly destroyed = new Subject<void>();
  private subscriber?: Redis;
  private subscribing?: Promise<void>;

  constructor(private readonly redis: RedisService) {}

  /**
   * The tenant's stream: "ready" once it is listening, then a "status" event per
   * change, and a "ping" now and then. Ends when the client disconnects.
   */
  stream(tenant: Tenant): Observable<MessageEvent> {
    const tenantId = tenant.id.toString();

    return defer(() => this.subscribe()).pipe(
      switchMap(() =>
        merge(
          this.changes.pipe(
            filter((change) => change.tenantId === tenantId),
            // tenantId stays on the server
            map((change): MessageEvent => ({
              type: 'status',
              data: {
                uid: change.uid,
                to: change.to,
                text: change.text,
                status: change.status,
                at: change.at,
              },
            })),
          ),
          of<MessageEvent>({ type: 'ready', data: {} }),
          interval(PING_MS).pipe(
            map((): MessageEvent => ({ type: 'ping', data: {} })),
          ),
        ),
      ),
      takeUntil(this.destroyed),
    );
  }

  onModuleDestroy() {
    this.destroyed.next();
    this.subscriber?.disconnect();
  }

  // Opens the shared subscriber once; a failed attempt is retried on the next stream
  private subscribe(): Promise<void> {
    this.subscribing ??= this.openSubscriber().catch((error: unknown) => {
      this.subscribing = undefined;
      throw error;
    });
    return this.subscribing;
  }

  private async openSubscriber() {
    this.subscriber = this.redis.duplicate();
    this.subscriber.on('message', (_channel: string, payload: string) => {
      try {
        this.changes.next(JSON.parse(payload) as StatusChange);
      } catch {
        this.logger.warn(`Ignored a bad status change: ${payload}`);
      }
    });
    await this.subscriber.subscribe(MESSAGE_STATUS_CHANNEL);
  }
}
