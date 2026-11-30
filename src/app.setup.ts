import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Env } from './config/env.js';

// Shared by main.ts and the e2e tests, so tests run the app with the same setup.
export function configureApp(app: NestExpressApplication): void {
  const config = app.get<ConfigService<Env, true>>(ConfigService);

  /**
   * Trust X-Forwarded-For only from a proxy on this machine or a private network
   * (e.g. Nginx on the host while the app runs in Docker), so req.ip is the visitor's IP.
   */
  app.set('trust proxy', ['loopback', 'uniquelocal']);
  // The dashboard runs on another origin and calls the API from the browser.
  app.enableCors({ origin: config.get('WEB_ORIGIN', { infer: true }) });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
}
