import { networkInterfaces } from 'node:os';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';
import type { Env } from '@app/common/config/env.js';
import { API_KEY_HEADER } from '@app/common/guards/api-key.guard.js';
import {
  SWAGGER_API_KEY,
  SWAGGER_CUSTOM_CSS,
  SWAGGER_CUSTOM_JS,
} from './swagger/swagger-ui.js';

const DOCS_PATH = 'docs';

async function bootstrap() {
  // rawBody: the DLR signature is checked on the exact bytes the carrier sent
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });
  // a full batch (1,000 messages of up to 1,600 characters) is well over the 100 KB default
  app.useBodyParser('json', { limit: '2mb' });
  configureApp(app);

  const swaggerConfig = new DocumentBuilder()
    .setTitle('SMS Gateway API')
    .setDescription(
      'Send SMS through a rate-limited carrier, with prepaid billing and delivery receipts.',
    )
    .setVersion('0.0.1')
    .addApiKey(
      { type: 'apiKey', in: 'header', name: API_KEY_HEADER },
      SWAGGER_API_KEY,
    )
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup(DOCS_PATH, app, document, {
    jsonDocumentUrl: `${DOCS_PATH}-json`,
    swaggerOptions: { persistAuthorization: true },
    customCss: SWAGGER_CUSTOM_CSS,
    customJsStr: SWAGGER_CUSTOM_JS,
  });

  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const port = config.get('PORT', { infer: true });
  await app.listen(port);
  printStartupInfo(port);
}

// first non-internal IPv4 address, so the API can be reached from other devices on the network.
function getNetworkAddress(): string | undefined {
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal)
        return address.address;
    }
  }
  return undefined;
}

function printStartupInfo(port: number): void {
  const networkAddress = getNetworkAddress();
  const docsHost = networkAddress ?? 'localhost';

  const divider = '='.repeat(45);

  const lines = [
    '',
    divider,
    '  API is running',
    '',
    `  Local:    http://localhost:${port}`,
  ];
  if (networkAddress)
    lines.push(`  Network:  http://${networkAddress}:${port}`);
  lines.push(
    `  Docs:     http://${docsHost}:${port}/${DOCS_PATH}`,
    divider,
    '',
  );

  console.log(lines.join('\n'));
}

await bootstrap();
