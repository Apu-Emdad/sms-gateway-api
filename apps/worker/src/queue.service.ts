import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@app/infra/prisma/prisma.service.js';
import type { WorkerEnv } from './worker.env.js';

// A message a slot has claimed, with what the carrier submit and the outcome need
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

/**
 * The queue: the messages table itself
 *
 * A message is due when it is ACCEPTED or QUEUED, its next_attempt_at has passed,
 * and no live lease (locked_until) is on it. Claiming one sets a lease, so a crashed
 * worker's message is claimed again once the lease runs out.
 */
@Injectable()
export class QueueService {
  // Last tenant served by this worker, for the round robin
  private lastTenantId = 0n;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<WorkerEnv, true>,
  ) {}

  /**
   * Claims the next due message, taking tenants in turn.
   *
   * Tenants with due messages are tried in id order, starting after the last one
   * served and wrapping around. So a 10,000-message campaign of one tenant gets
   * every other claim at most, and another tenant's OTP goes out almost at once.
   */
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

  /**
   * One statement, so it is atomic on its own: the oldest due message of the tenant,
   * locked with SKIP LOCKED so slots and workers never wait for or take the same row.
   */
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
