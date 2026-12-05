import { HttpStatus, Injectable } from '@nestjs/common';
import type { Result } from '@app/common/interfaces/result.interface.js';

@Injectable()
export class HealthService {
  check(): Result {
    return {
      status: HttpStatus.OK,
      message: 'API is up',
      data: { status: 'ok' },
    };
  }
}
