import { createHash } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Prisma } from '@app/infra/generated/prisma/client.js';
import type { Result } from '@app/common/interfaces/result.interface.js';

type Tx = Prisma.TransactionClient;

export type IdempotencyClaim =
  { kind: 'new'; keyId: bigint } | { kind: 'replay'; result: Result };

@Injectable()
export class IdempotencyService {
  async claim(
    tx: Tx,
    tenantId: bigint,
    key: string,
    request: unknown,
  ): Promise<IdempotencyClaim> {
    const requestHash = hashRequest(request);

    const inserted = await tx.$queryRaw<{ id: bigint }[]>`
      INSERT INTO idempotency_keys (tenant_id, key, request_hash)
      VALUES (${tenantId}, ${key}, ${requestHash})
      ON CONFLICT (tenant_id, key) DO NOTHING
      RETURNING id`;
    if (inserted.length) return { kind: 'new', keyId: inserted[0].id };

    const saved = await tx.idempotencyKey.findUniqueOrThrow({
      where: { tenantId_key: { tenantId, key } },
    });

    if (saved.requestHash !== requestHash) {
      throw new UnprocessableEntityException(
        'Idempotency-Key was already used with a different request',
      );
    }
    // not expected: the response is saved in the same transaction as the key
    if (saved.responseStatus === null || saved.responseBody === null) {
      throw new ConflictException(
        'A request with this Idempotency-Key is still in progress',
      );
    }
    return { kind: 'replay', result: saved.responseBody as unknown as Result };
  }

  // saves the response, so a repeat of the request gets exactly the same answer
  async saveResponse(tx: Tx, keyId: bigint, result: Result): Promise<void> {
    await tx.idempotencyKey.update({
      where: { id: keyId },
      data: {
        responseStatus: result.status,
        responseBody: result as unknown as Prisma.InputJsonValue,
      },
    });
  }
}

function hashRequest(request: unknown): string {
  return createHash('sha256').update(canonicalJson(request)).digest('hex');
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, item]) => `${JSON.stringify(name)}:${canonicalJson(item)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}
