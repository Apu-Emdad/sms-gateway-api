import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { Tenant } from '@app/infra/generated/prisma/client.js';

/**
 * The tenant that sent the request, set by ApiKeyGuard.
 * Only use it on routes without @Public(); there it is always set.
 */
export const CurrentTenant = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Tenant =>
    context.switchToHttp().getRequest<Request>().tenant as Tenant,
);
