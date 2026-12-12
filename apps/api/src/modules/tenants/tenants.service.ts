import { HttpStatus, Injectable } from '@nestjs/common';
import type { Tenant } from '@app/infra/generated/prisma/client.js';
import { MessageStatus } from '@app/infra/generated/prisma/enums.js';
import type { Result } from '@app/common/interfaces/result.interface.js';
import { PrismaService } from '@app/infra/prisma/prisma.service.js';
import type { SetCallbackUrlDto } from './tenants.dto.js';

@Injectable()
export class TenantsService {
  constructor(private readonly prisma: PrismaService) {}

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
        callbackUrl: tenant.callbackUrl,
        counts,
      },
    };
  }

  async setCallbackUrl(
    tenant: Tenant,
    dto: SetCallbackUrlDto,
  ): Promise<Result> {
    const updated = await this.prisma.tenant.update({
      where: { id: tenant.id },
      data: { callbackUrl: dto.url },
      select: { callbackUrl: true },
    });
    return {
      status: HttpStatus.OK,
      message: updated.callbackUrl
        ? 'Callback URL saved'
        : 'Callback URL removed',
      data: { callbackUrl: updated.callbackUrl },
    };
  }
}
