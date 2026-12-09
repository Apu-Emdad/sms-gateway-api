import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { WorkerEnv } from './worker.env.js';
import { WorkerModule } from './worker.module.js';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();

  const config = app.get<ConfigService<WorkerEnv, true>>(ConfigService);
  printStartupInfo(config);
}

function printStartupInfo(config: ConfigService<WorkerEnv, true>): void {
  const divider = '='.repeat(45);

  const lines = [
    '',
    divider,
    '  Worker is running',
    '',
    `  Submit slots:   ${config.get('WORKER_CONCURRENCY', { infer: true })}`,
    `  Rate limit:     ${config.get('WORKER_RATE_LIMIT_PER_SECOND', { infer: true })} submits/s`,
    `  Carrier:        ${config.get('CARRIER_URL', { infer: true })}`,
    `  Webhook slots:  ${config.get('WEBHOOK_CONCURRENCY', { infer: true })}`,
    divider,
    '',
  ];

  console.log(lines.join('\n'));
}

await bootstrap();
