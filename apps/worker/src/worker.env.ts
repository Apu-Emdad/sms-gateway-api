import { IsInt, IsPositive, IsUrl, Min } from 'class-validator';
import { Env } from '@app/common/config/env.js';
import { validateEnvWith } from '@app/common/utils/validate-env.js';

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

  // webhook loop: its own slots, so tenant endpoints never slow down sending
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

// used by ConfigModule: throws on startup when a variable is missing or invalid.
export const validateWorkerEnv = validateEnvWith(WorkerEnv);
