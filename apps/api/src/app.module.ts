import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ErrorLoggerModule } from '@app/common/error-logger/error-logger.module.js';
import { ApiKeyGuard } from '@app/common/guards/api-key.guard.js';
import { HttpExceptionFilter } from '@app/common/filters/http-exception.filter.js';
import { ErrorMessageInterceptor } from '@app/common/interceptors/error-message.interceptor.js';
import { validateEnv } from '@app/common/config/env.js';
import { PrismaModule } from '@app/infra/prisma/prisma.module.js';
import { RedisModule } from '@app/infra/redis/redis.module.js';
import { DlrModule } from './modules/dlr/dlr.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { MessagesModule } from './modules/messages/messages.module.js';
import { StreamModule } from './modules/stream/stream.module.js';
import { TenantsModule } from './modules/tenants/tenants.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
    }),
    PrismaModule,
    RedisModule,
    ErrorLoggerModule,
    HealthModule,
    TenantsModule,
    MessagesModule,
    DlrModule,
    StreamModule,
  ],
  providers: [
    // needs a tenant API key on every route without @Public().
    { provide: APP_GUARD, useClass: ApiKeyGuard },
    // passes the route's @ErrorMessage to HttpExceptionFilter.
    { provide: APP_INTERCEPTOR, useClass: ErrorMessageInterceptor },
    // sends every error that escapes a request in the Result shape.
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
  ],
})
export class AppModule {}
