import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { EmptyQueryPipe } from '@app/common/pipes/empty-query.pipe.js';
import type { Env } from '@app/common/config/env.js';

// shared by main.ts and the integration tests, so tests run the app with the same setup.
export function configureApp(app: NestExpressApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);

  app.set('trust proxy', ['loopback', 'uniquelocal']);

  app.enableCors({ origin: config.get('WEB_ORIGIN', { infer: true }) });
  app.useGlobalPipes(
    new EmptyQueryPipe(),
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
}
