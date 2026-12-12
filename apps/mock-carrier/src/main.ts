import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { CarrierEnv } from './carrier.env.js';
import { CarrierModule } from './carrier.module.js';

async function bootstrap() {
  const app = await NestFactory.create(CarrierModule);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  // close cleanly on docker stop / Ctrl+C
  app.enableShutdownHooks();

  const config = app.get<ConfigService<CarrierEnv, true>>(ConfigService);
  const port = config.get('CARRIER_PORT', { infer: true });
  const gatewayUrl = config.get('CARRIER_GATEWAY_URL', { infer: true });
  await app.listen(port);
  printStartupInfo(port, gatewayUrl);
}

function printStartupInfo(port: number, gatewayUrl: string): void {
  const divider = '='.repeat(45);

  const lines = [
    '',
    divider,
    '  Mock carrier is running',
    '',
    `  Local:    http://localhost:${port}`,
    `  Submit:   http://localhost:${port}/submit`,
    `  DLRs to:  ${gatewayUrl}/carrier/dlr`,
    divider,
    '',
  ];

  console.log(lines.join('\n'));
}

await bootstrap();
