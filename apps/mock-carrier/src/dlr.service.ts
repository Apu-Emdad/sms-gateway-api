import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import type { CarrierEnv } from './carrier.env.js';
import { randomBetween } from './random.js';

type DlrStatus = 'DELIVRD' | 'UNDELIV' | 'EXPIRED';

/**
 * Delivery receipts (DLRs)
 *
 * Builds, signs and sends the DLR for an accepted message to the gateway's
 * POST /carrier/dlr. Sometimes sends the same DLR twice, as the task asks.
 */
@Injectable()
export class DlrService {
  private readonly logger = new Logger(DlrService.name);

  constructor(private readonly config: ConfigService<CarrierEnv, true>) {}

  // Sends the DLR after a random delay (CARRIER_DLR_MIN_MS to CARRIER_DLR_MAX_MS)
  schedule(carrierId: string): void {
    const delay = randomBetween(
      this.config.get('CARRIER_DLR_MIN_MS', { infer: true }),
      this.config.get('CARRIER_DLR_MAX_MS', { infer: true }),
    );
    setTimeout(() => void this.send(carrierId), delay);
  }

  /**
   * Sends the DLR now, and sometimes the same DLR again a moment later.
   * A duplicate has the same body and signature, as a real carrier resend would.
   */
  async send(carrierId: string): Promise<void> {
    // 1. building the body
    const body = JSON.stringify({
      carrier_id: carrierId,
      status: this.pickStatus(),
      timestamp: new Date().toISOString(),
    });

    // 2. signing it: hex HMAC-SHA256 of the raw body with DLR_SECRET
    const signature = createHmac(
      'sha256',
      this.config.get('DLR_SECRET', { infer: true }),
    )
      .update(body)
      .digest('hex');

    // 3. sending it
    await this.post(carrierId, body, signature);

    // 4. sending it again for some messages
    if (
      Math.random() <
      this.config.get('CARRIER_DLR_DUPLICATE_RATE', { infer: true })
    ) {
      await sleep(randomBetween(100, 2000));
      await this.post(carrierId, body, signature);
    }
  }

  // DELIVRD, UNDELIV or EXPIRED, by the configured split
  private pickStatus(): DlrStatus {
    const delivered = this.config.get('CARRIER_DLR_DELIVERED_RATE', {
      infer: true,
    });
    const undelivered = this.config.get('CARRIER_DLR_UNDELIVERED_RATE', {
      infer: true,
    });

    const roll = Math.random();
    if (roll < delivered) return 'DELIVRD';
    if (roll < delivered + undelivered) return 'UNDELIV';
    return 'EXPIRED';
  }

  // One POST to the gateway; a failure is only logged, the DLR is not retried
  private async post(carrierId: string, body: string, signature: string) {
    const url = `${this.config.get('CARRIER_GATEWAY_URL', { infer: true })}/carrier/dlr`;
    try {
      // body is the signed string; axios sends a string as it is
      const res = await axios.post(url, body, {
        headers: {
          'Content-Type': 'application/json',
          'X-Signature': signature,
        },
        validateStatus: () => true,
      });
      this.logger.log(
        `DLR ${carrierId} ${body} sig=${signature} -> ${res.status}`,
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`DLR ${carrierId} failed: ${reason}`);
    }
  }
}
