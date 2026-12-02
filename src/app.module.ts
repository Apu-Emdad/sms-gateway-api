import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ErrorLoggerModule } from './common/error-logger/error-logger.module.js';
import { ApiKeyGuard } from './common/guards/api-key.guard.js';
import { HttpExceptionFilter } from './common/filters/http-exception.filter.js';
import { ErrorMessageInterceptor } from './common/interceptors/error-message.interceptor.js';
import { validateEnv } from './config/env.js';
import { HealthController } from './health/health.controller.js';
import { PrismaModule } from './infra/prisma/prisma.module.js';
import { RedisModule } from './infra/redis/redis.module.js';
import { DlrModule } from './modules/dlr/dlr.module.js';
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
    TenantsModule,
    MessagesModule,
    DlrModule,
    StreamModule,
  ],
  controllers: [HealthController],
  providers: [
    // Needs a tenant API key on every route without @Public().
    { provide: APP_GUARD, useClass: ApiKeyGuard },
    // Passes the route's @ErrorMessage to HttpExceptionFilter.
    { provide: APP_INTERCEPTOR, useClass: ErrorMessageInterceptor },
    // Sends every error that escapes a request in the Result shape.
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
  ],
})
export class AppModule {}
