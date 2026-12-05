import { Body, Controller, Get, Put, Res } from '@nestjs/common';
import { ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import type { Tenant } from '../../generated/prisma/client.js';
import { SWAGGER_API_KEY } from '../../swagger/swagger-ui.js';
import { SetCallbackUrlDto } from './dto/set-callback-url.dto.js';
import { TenantsService } from './tenants.service.js';

@ApiTags('Tenants')
@ApiSecurity(SWAGGER_API_KEY)
@Controller('v1')
export class TenantsController {
  constructor(private readonly tenantsService: TenantsService) {}

  @Get('balance')
  @ApiOperation({
    summary: 'Balance and a count of messages per status',
  })
  async getBalance(@CurrentTenant() tenant: Tenant, @Res() res: Response) {
    const result = await this.tenantsService.getBalance(tenant);
    res.status(result.status).json(result);
  }

  @Put('callback-url')
  @ApiOperation({
    summary: 'Set the webhook URL for final statuses; null turns webhooks off',
  })
  async setCallbackUrl(
    @CurrentTenant() tenant: Tenant,
    @Body() dto: SetCallbackUrlDto,
    @Res() res: Response,
  ) {
    const result = await this.tenantsService.setCallbackUrl(tenant, dto);
    res.status(result.status).json(result);
  }
}
