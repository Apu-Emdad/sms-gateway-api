import { HttpStatus, Injectable } from '@nestjs/common';
import type { Tenant } from '../../generated/prisma/client.js';
import { MessageStatus } from '../../generated/prisma/enums.js';
import type { Result } from '../../common/interfaces/result.interface.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';

@Injectable()
export class TenantsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The calling tenant's balance and a count of its messages in each status.
   * Every status is listed, with 0 when it has none. Money is in minor units (1 = 0.01).
   */
  async getBalance(tenant: Tenant): Promise<Result> {
    const groups = await this.prisma.message.groupBy({
      by: ['status'],
      where: { tenantId: tenant.id },
      _count: { _all: true },
    });

    const counts = Object.fromEntries(
      Object.values(MessageStatus).map((status) => [status, 0]),
    ) as Record<MessageStatus, number>;
    for (const group of groups) counts[group.status] = group._count._all;

    return {
      status: HttpStatus.OK,
      message: 'Balance found',
      data: {
        uid: tenant.uid,
        name: tenant.name,
        balance: tenant.balance,
        openingBalance: tenant.openingBalance,
        counts,
      },
    };
  }
}
