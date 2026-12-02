import { HttpStatus, Injectable } from '@nestjs/common';
import type { Tenant } from '../../generated/prisma/client.js';
import type { Result } from '../../common/interfaces/result.interface.js';

@Injectable()
export class TenantsService {
  /**
   * The calling tenant's own account.
   * Leaves out the numeric id and the API key hash. Money is in minor units (1 = 0.01).
   */
  getMe(tenant: Tenant): Result {
    return {
      status: HttpStatus.OK,
      message: 'Tenant found',
      data: {
        uid: tenant.uid,
        name: tenant.name,
        balance: tenant.balance,
        openingBalance: tenant.openingBalance,
        callbackUrl: tenant.callbackUrl,
      },
    };
  }
}
