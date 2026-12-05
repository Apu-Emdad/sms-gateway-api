import {
  Injectable,
  type ArgumentMetadata,
  type PipeTransform,
} from '@nestjs/common';

/**
 * Drops empty query params
 *
 * `?status=&from=` arrives as { status: '', from: '' }. An empty value means
 * "no filter" (the dashboard's "All"), so it is removed before validation and the
 * DTO sees the field as missing, which @IsOptional() already allows.
 * Only touches query strings; bodies and route params are left as they are.
 */
@Injectable()
export class EmptyQueryPipe implements PipeTransform {
  transform(value: unknown, metadata: ArgumentMetadata) {
    if (
      metadata.type !== 'query' ||
      typeof value !== 'object' ||
      value === null
    ) {
      return value;
    }
    return Object.fromEntries(
      Object.entries(value).filter(([, item]) => item !== ''),
    );
  }
}
