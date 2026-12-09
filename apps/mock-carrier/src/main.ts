/**
 * Mock carrier
 *
 * A second Nest app in this repo that stands in for the mobile operator.
 * POST /submit accepts an SMS and returns a carrier_id; a signed DLR is sent to
 * the gateway's POST /carrier/dlr a few seconds later. It fails on purpose (429,
 * 503, 400, timeouts, duplicate and early DLRs) so the gateway can be tested.
 *
 * Built with the API into dist/; run it with `yarn carrier:dev`, or in Docker
 * with `node dist/mock-carrier/main.js`.
 */
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { CarrierEnv } from './carrier.env.js';
import { CarrierModule } from './carrier.module.js';

async function bootstrap() {
  const app = await NestFactory.create(CarrierModule);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  // Close cleanly on docker stop / Ctrl+C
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
