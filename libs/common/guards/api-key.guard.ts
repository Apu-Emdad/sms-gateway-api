import { createHash } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { Tenant } from '@app/infra/generated/prisma/client.js';
import { PrismaService } from '@app/infra/prisma/prisma.service.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';

// Header every tenant request sends its API key in
export const API_KEY_HEADER = 'X-API-Key';

declare module 'express' {
  interface Request {
    tenant?: Tenant;
  }
}

/**
 * Global API key guard
 *
 * Every route needs a tenant API key in the X-API-Key header, unless it has @Public().
 * The key is hashed with SHA-256 and looked up in tenants.api_key_hash; the plain key
 * is never stored. The tenant found is put on request.tenant for @CurrentTenant().
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(
      IS_PUBLIC_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const apiKey = request.header(API_KEY_HEADER);
    if (!apiKey) throw new UnauthorizedException('Missing API key');

    const apiKeyHash = createHash('sha256').update(apiKey).digest('hex');
    const tenant = await this.prisma.tenant.findUnique({
      where: { apiKeyHash },
    });
    if (!tenant) throw new UnauthorizedException('Invalid API key');

    request.tenant = tenant;
    return true;
  }
}
