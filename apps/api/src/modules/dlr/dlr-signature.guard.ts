import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import type { Env } from '@app/common/config/env.js';

export const SIGNATURE_HEADER = 'X-Signature';

/**
 * DLR signature check
 *
 * X-Signature must be the hex HMAC-SHA256 of the raw request body with DLR_SECRET.
 * It runs before the body is validated or anything is read from the database, so a
 * missing or wrong signature returns 401 and changes nothing.
 */
@Injectable()
export class DlrSignatureGuard implements CanActivate {
  constructor(private readonly config: ConfigService<Env, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<RawBodyRequest<Request>>();
    const signature = request.header(SIGNATURE_HEADER);
    if (!signature || !request.rawBody) {
      throw new UnauthorizedException('Missing signature');
    }

    const expected = createHmac(
      'sha256',
      this.config.get('DLR_SECRET', { infer: true }),
    )
      .update(request.rawBody)
      .digest();
    const given = Buffer.from(signature, 'hex');

    // timingSafeEqual: the time taken does not reveal how much of it matched
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new UnauthorizedException('Invalid signature');
    }
    return true;
  }
}
