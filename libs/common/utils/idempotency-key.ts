import { BadRequestException } from '@nestjs/common';

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';

// The header is optional, but when sent it must be 1 to 255 characters
export function checkIdempotencyKey(
  key: string | undefined,
): string | undefined {
  if (key === undefined) return key;
  if (key.length === 0 || key.length > 255) {
    throw new BadRequestException(
      `${IDEMPOTENCY_HEADER} must be 1 to 255 characters`,
    );
  }
  return key;
}
