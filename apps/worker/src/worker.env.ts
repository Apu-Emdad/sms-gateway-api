import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { IsInt, IsPositive, IsUrl, Min, validateSync } from 'class-validator';
import { Env } from '@app/common/config/env.js';

/**
 * Settings of the worker
 *
 * Everything the API needs (database, Redis) plus the worker's own values.
 * Every worker value is required; .env.example has working numbers.
 */
export class WorkerEnv extends Env {
  @IsUrl({ require_tld: false })
  CARRIER_URL: string;

  @IsInt()
  @IsPositive()
  WORKER_CONCURRENCY: number;

  @IsInt()
  @IsPositive()
  WORKER_RATE_LIMIT_PER_SECOND: number;

  @IsInt()
  @IsPositive()
  WORKER_MAX_ATTEMPTS: number;

  @IsInt()
  @IsPositive()
  WORKER_SUBMIT_TIMEOUT_MS: number;

  @IsInt()
  @IsPositive()
  WORKER_LEASE_MS: number;

  @IsInt()
  @Min(0)
  WORKER_POLL_MS: number;

  // Webhook loop: its own slots, so tenant endpoints never slow down sending
  @IsInt()
  @IsPositive()
  WEBHOOK_CONCURRENCY: number;

  @IsInt()
  @IsPositive()
  WEBHOOK_TIMEOUT_MS: number;

  @IsInt()
  @IsPositive()
  WEBHOOK_MAX_ATTEMPTS: number;

  @IsInt()
  @Min(0)
  WEBHOOK_POLL_MS: number;
}

// Used by ConfigModule: throws on startup when a variable is missing or invalid.
export function validateWorkerEnv(config: Record<string, unknown>): WorkerEnv {
  const env = plainToInstance(WorkerEnv, config, {
    enableImplicitConversion: true,
    exposeDefaultValues: true,
  });
  const errors = validateSync(env, { skipMissingProperties: false });
  if (errors.length) {
    const problems = errors
      .map(
        (error) =>
          `  - ${error.property}: ${Object.values(error.constraints ?? {}).join(', ')}`,
      )
      .join('\n');
    throw new Error(`Invalid environment variables:\n${problems}`);
  }
  return env;
}
