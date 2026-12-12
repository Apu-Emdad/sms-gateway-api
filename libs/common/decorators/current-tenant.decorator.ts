import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { Tenant } from '@app/infra/generated/prisma/client.js';

export const CurrentTenant = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Tenant =>
    context.switchToHttp().getRequest<Request>().tenant as Tenant,
);
