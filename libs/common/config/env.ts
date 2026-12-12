import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsPositive,
  IsString,
  IsUrl,
  Max,
  Min,
} from 'class-validator';
import { validateEnvWith } from '@app/common/utils/validate-env.js';

export class Env {
  @IsIn(['development', 'test', 'production'])
  NODE_ENV: 'development' | 'test' | 'production' = 'development';

  @IsInt()
  @IsPositive()
  PORT: number = 5000;

  @IsUrl({ protocols: ['postgres', 'postgresql'], require_tld: false })
  DATABASE_URL: string;

  @IsString()
  @IsNotEmpty()
  REDIS_HOST: string;

  @IsInt()
  @IsPositive()
  REDIS_PORT: number;

  // Redis database number (0 to 15). Apps that share one Redis server use different numbers.
  @IsInt()
  @Min(0)
  @Max(15)
  REDIS_DB: number = 0;

  // origin of the dashboard, allowed by CORS to call the API
  @IsUrl({ require_tld: false })
  WEB_ORIGIN: string = 'http://localhost:5001';

  // shared with the carrier: DLRs are signed with it (X-Signature)
  @IsString()
  @IsNotEmpty()
  DLR_SECRET: string;
}

// used by ConfigModule: throws on startup when a variable is missing or invalid.
export const validateEnv = validateEnvWith(Env);
