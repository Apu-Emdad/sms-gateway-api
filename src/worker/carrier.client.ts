import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ClaimedMessage } from './queue.service.js';
import type { WorkerEnv } from './worker.env.js';

/**
 * What a submit means for the message:
 * - accepted: the carrier took it (200 with a carrier_id)
 * - retry: try again later (429, 503 or another 5xx, timeout, network error)
 * - rejected: never retry (400 or another 4xx)
 */
export type SubmitOutcome =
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
  async submit(message: ClaimedMessage): Promise<SubmitOutcome> {
    const url = `${this.config.get('CARRIER_URL', { infer: true })}/submit`;
    const timeoutMs = this.config.get('WORKER_SUBMIT_TIMEOUT_MS', {
      infer: true,
    });

    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message_id: message.uid,
          to: message.toNumber,
          from: message.sender,
          text: message.text,
          encoding: message.encoding,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      return {
        kind: 'retry',
        reason: timedOut
          ? `timeout after ${timeoutMs} ms`
          : `network error: ${error instanceof Error ? error.message : String(error)}`,
      };
    }

    const body = (await res.json().catch(() => ({}))) as {
      carrier_id?: unknown;
      error?: unknown;
    };
    if (res.ok && typeof body.carrier_id === 'string') {
      return { kind: 'accepted', carrierId: body.carrier_id };
    }

    const reason = `HTTP ${res.status}${typeof body.error === 'string' ? ` ${body.error}` : ''}`;
    if (res.status === 429 || res.status >= 500)
      return { kind: 'retry', reason };
    return { kind: 'rejected', reason };
  }
}
