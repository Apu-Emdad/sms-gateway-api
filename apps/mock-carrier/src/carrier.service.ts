import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CarrierEnv } from './carrier.env.js';
import { DlrService } from './dlr.service.js';
import type { SubmitDto } from './carrier.dto.js';
import { randomBetween } from './random.js';

/**
 * What the controller sends back for a submit.
 * `noReply` means the connection is closed without any response (a timeout).
 */
export type SubmitReply =
  { status: number; body?: Record<string, string> } | { noReply: true };

/**
 * Submit handling
 *
 * Accepts or rejects a submit the way the task describes, including the failures
 * it makes on purpose. State is kept in memory, so only one carrier runs.
 */
@Injectable()
export class CarrierService {
  private readonly logger = new Logger(CarrierService.name);

  // message_id -> carrier_id, so a retried submit gets the same carrier_id and no second DLR
  private readonly accepted = new Map<string, string>();

  // Times (ms) of the submits let through in the last second, for the 429 limit
  private recentSubmits: number[] = [];

  constructor(
    private readonly config: ConfigService<CarrierEnv, true>,
    private readonly dlrService: DlrService,
  ) {}

  async submit(dto: SubmitDto): Promise<SubmitReply> {
    const messageId = dto.message_id;

    // 1. over 50 submits in the last second: 429 right away
    if (this.overRateLimit()) {
      this.logger.log(`SUBMIT ${messageId} -> 429`);
      return { status: HttpStatus.TOO_MANY_REQUESTS };
    }

    // 2. the carrier's response time
    await sleep(
      randomBetween(
        this.config.get('CARRIER_RESPONSE_MIN_MS', { infer: true }),
        this.config.get('CARRIER_RESPONSE_MAX_MS', { infer: true }),
      ),
    );

    // 3. a retry of a message it already took: same carrier_id, nothing is sent again
    const known = this.accepted.get(messageId);
    if (known) {
      this.logger.log(`SUBMIT ${messageId} -> 200 ${known} (already accepted)`);
      return { status: HttpStatus.OK, body: { carrier_id: known } };
    }

    // 4. failures on purpose: one roll decides 503, 400 or a timeout
    const unavailable = this.config.get('CARRIER_503_RATE', { infer: true });
    const invalid = this.config.get('CARRIER_400_RATE', { infer: true });
    const timeout = this.config.get('CARRIER_TIMEOUT_RATE', { infer: true });

    const roll = Math.random();

    if (roll < unavailable) {
      this.logger.log(`SUBMIT ${messageId} -> 503`);
      return { status: HttpStatus.SERVICE_UNAVAILABLE };
    }
    if (roll < unavailable + invalid) {
      this.logger.log(`SUBMIT ${messageId} -> 400 INVALID_DESTINATION`);
      return {
        status: HttpStatus.BAD_REQUEST,
        body: { error: 'INVALID_DESTINATION' },
      };
    }

    // 5. accepted: a new carrier_id, remembered for retries
    const carrierId = `c-${randomBytes(8).toString('hex')}`;
    this.accepted.set(messageId, carrierId);

    // 6. timeout: accepted and delivered, but the caller never gets a response
    if (roll < unavailable + invalid + timeout) {
      this.logger.log(
        `SUBMIT ${messageId} -> timeout (accepted as ${carrierId})`,
      );
      this.dlrService.schedule(carrierId);
      await sleep(this.config.get('CARRIER_TIMEOUT_MS', { infer: true }));
      return { noReply: true };
    }

    // 7. early DLR: it reaches the gateway before this submit response does
    if (
      Math.random() < this.config.get('CARRIER_DLR_EARLY_RATE', { infer: true })
    ) {
      this.logger.log(`SUBMIT ${messageId} -> early DLR first (${carrierId})`);
      await this.dlrService.send(carrierId);
    } else {
      this.dlrService.schedule(carrierId);
    }

    this.logger.log(`SUBMIT ${messageId} -> 200 ${carrierId}`);
    return { status: HttpStatus.OK, body: { carrier_id: carrierId } };
  }

  // Sliding one-second window over the whole carrier, not per client
  private overRateLimit(): boolean {
    const now = Date.now();
    this.recentSubmits = this.recentSubmits.filter((time) => now - time < 1000);

    const limit = this.config.get('CARRIER_RATE_LIMIT_PER_SECOND', {
      infer: true,
    });
    if (this.recentSubmits.length >= limit) return true;

    this.recentSubmits.push(now);
    return false;
  }
}
