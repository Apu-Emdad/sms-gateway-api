import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { type AxiosResponse } from 'axios';
import type { ClaimedMessage } from './queue.service.js';
import type { WorkerEnv } from './worker.env.js';
import { errorText } from '@app/common/utils/error-text.js';

/**
 * What a submit means for the message:
 * - accepted: the carrier took it (200 with a carrier_id)
 * - retry: try again later (429, 503 or another 5xx, timeout, network error)
 * - rejected: never retry (400 or another 4xx)
 */
export type CarrierOutput =
  | { kind: 'accepted'; carrierId: string }
  | { kind: 'retry'; reason: string }
  | { kind: 'rejected'; reason: string };

// HTTP client for the carrier's POST /submit
@Injectable()
export class CarrierClient {
  constructor(private readonly config: ConfigService<WorkerEnv, true>) {}

  /**
   * Submits with message_id = the message uid, also on a retry. After a timeout the
   * carrier may already have the message; sending the same message_id again gets the
   * same carrier_id back instead of a second SMS.
   */
  async submit(message: ClaimedMessage): Promise<CarrierOutput> {
    const url = `${this.config.get('CARRIER_URL', { infer: true })}/submit`;
    const timeoutMs = this.config.get('WORKER_SUBMIT_TIMEOUT_MS', {
      infer: true,
    });

    let res: AxiosResponse<unknown>;

    try {
      res = await axios.post(
        url,
        {
          message_id: message.uid,
          to: message.toNumber,
          from: message.sender,
          text: message.text,
          encoding: message.encoding,
        },
        {
          // Every status is an answer to sort below, not an error
          validateStatus: () => true,
          // Aborts after the whole time, not only when the connection goes quiet
          signal: AbortSignal.timeout(timeoutMs),
        },
      );
    } catch (error) {
      return {
        kind: 'retry',
        reason: axios.isCancel(error)
          ? `timeout after ${timeoutMs} ms`
          : `network error: ${errorText(error)}`,
      };
    }

    // A reply that is not JSON comes back as a string
    const body = (
      typeof res.data === 'object' && res.data !== null ? res.data : {}
    ) as { carrier_id?: unknown; error?: unknown };

    const ok = res.status >= 200 && res.status < 300;

    if (ok && typeof body.carrier_id === 'string') {
      return { kind: 'accepted', carrierId: body.carrier_id };
    }

    const reason = `HTTP ${res.status}${typeof body.error === 'string' ? ` ${body.error}` : ''}`;

    if (res.status === 429 || res.status >= 500)
      return { kind: 'retry', reason };
    return { kind: 'rejected', reason };
  }
}
