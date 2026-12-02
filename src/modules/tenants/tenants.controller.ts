import { Controller, Get, Res } from '@nestjs/common';
import { ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import type { Tenant } from '../../generated/prisma/client.js';
import { SWAGGER_API_KEY } from '../../swagger/swagger-ui.js';
import { TenantsService } from './tenants.service.js';

@ApiTags('Tenants')
@ApiSecurity(SWAGGER_API_KEY)
@Controller('tenants')
export class TenantsController {
  constructor(private readonly tenantsService: TenantsService) {}

  @Get('me')
  @ApiOperation({
    summary: 'The tenant that owns the API key, with its balance',
  })
  getMe(@CurrentTenant() tenant: Tenant, @Res() res: Response) {
    const result = this.tenantsService.getMe(tenant);
    res.status(result.status).json(result);
  }
}
