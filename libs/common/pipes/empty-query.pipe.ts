import {
  Injectable,
  type ArgumentMetadata,
  type PipeTransform,
} from '@nestjs/common';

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
