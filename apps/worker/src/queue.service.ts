import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@app/infra/prisma/prisma.service.js';
import type { WorkerEnv } from './worker.env.js';

// a message a slot has claimed, with what the carrier submit and the outcome need
export interface ClaimedMessage {
  id: bigint;
  uid: string;
  tenantId: bigint;
  toNumber: string;
  sender: string;
  text: string;
  encoding: 'GSM7' | 'UCS2';
  price: number;
  attempts: number;
}

@Injectable()
export class QueueService {
  // last tenant served by this worker, for the round robin
  private lastTenantId = 0n;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<WorkerEnv, true>,
  ) {}

  async claimNext(): Promise<ClaimedMessage | null> {
    const tenants = await this.prisma.$queryRaw<{ id: bigint }[]>`
      SELECT t.id FROM tenants t
      WHERE EXISTS (
        SELECT 1 FROM messages m
        WHERE m.tenant_id = t.id
          AND m.status IN ('ACCEPTED', 'QUEUED')
          AND m.next_attempt_at <= now()
          AND (m.locked_until IS NULL OR m.locked_until <= now())
      )
      ORDER BY t.id <= ${this.lastTenantId}, t.id`;

    for (const { id: tenantId } of tenants) {
      const message = await this.claimFromTenant(tenantId);
      if (message) {
        this.lastTenantId = tenantId;
        return message;
      }
    }

    return null;
  }

  private async claimFromTenant(
    tenantId: bigint,
  ): Promise<ClaimedMessage | null> {
    const leaseMs = this.config.get('WORKER_LEASE_MS', { infer: true });

    const rows = await this.prisma.$queryRaw<ClaimedMessage[]>`
      UPDATE messages m
      SET locked_until = now() + ${leaseMs} * interval '1 millisecond',
          attempts = m.attempts + 1,
          updated_at = now()
      WHERE m.id = (
        SELECT id FROM messages
        WHERE tenant_id = ${tenantId}
          AND status IN ('ACCEPTED', 'QUEUED')
          AND next_attempt_at <= now()
          AND (locked_until IS NULL OR locked_until <= now())
        ORDER BY next_attempt_at, id
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING m.id, m.uid, m.tenant_id AS "tenantId", m.to_number AS "toNumber",
        m.sender, m.text, m.encoding::text AS encoding, m.price, m.attempts`;

    return rows[0] ?? null;
  }
}
