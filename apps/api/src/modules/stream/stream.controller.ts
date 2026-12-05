import { Controller, Sse, type MessageEvent } from '@nestjs/common';
import { ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Observable } from 'rxjs';
import { CurrentTenant } from '@app/common/decorators/current-tenant.decorator.js';
import type { Tenant } from '@app/infra/generated/prisma/client.js';
import { SWAGGER_API_KEY } from '../../swagger/swagger-ui.js';
import { StreamService } from './stream.service.js';

@ApiTags('Messages')
@ApiSecurity(SWAGGER_API_KEY)
@Controller('v1')
export class StreamController {
  constructor(private readonly streamService: StreamService) {}

  /**
   * Server-Sent Events. Needs X-API-Key like every route, so a browser reads it
   * with fetch (EventSource cannot send headers).
   */
  @Sse('stream')
  @ApiOperation({
    summary:
      "Live status changes of the tenant's messages (Server-Sent Events)",
  })
  stream(@CurrentTenant() tenant: Tenant): Observable<MessageEvent> {
    return this.streamService.stream(tenant);
  }
}
