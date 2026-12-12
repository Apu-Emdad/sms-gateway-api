import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ErrorLoggerService } from '../error-logger/error-logger.service.js';
import type { Result } from '../interfaces/result.interface.js';

const GENERIC_ERROR_MESSAGE = 'An error occurred';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  constructor(private readonly errorLogger: ErrorLoggerService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const context = `${req.method} ${req.path}`;

    if (!(exception instanceof HttpException)) {
      const result: Result = this.errorLogger.logError({
        errorMessage: req.errorMessage ?? GENERIC_ERROR_MESSAGE,
        errorStack: exception,
        context,
      });
      res.status(result.status).json(result);
      return;
    }

    const status = exception.getStatus();
    const body = exception.getResponse() as
      string | { message?: unknown; error?: string };
    const bodyMessage = typeof body === 'string' ? body : body.message;

    const result: Result = {
      status,
      message:
        typeof bodyMessage === 'string'
          ? bodyMessage
          : Array.isArray(bodyMessage)
            ? 'Validation failed'
            : exception.message,
      error:
        typeof body === 'string'
          ? exception.name
          : (body.error ?? exception.name),
      context,
    };
    if (Array.isArray(bodyMessage)) result.data = bodyMessage;

    res.status(status).json(result);
  }
}
