import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

// route works without an API key; ApiKeyGuard skips it and request.tenant is not set.
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
