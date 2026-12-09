import { applyDecorators } from '@nestjs/common';
import {
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
  IsUrl,
  Max,
  Min,
} from 'class-validator';
import { validateEnvWith } from '@app/common/utils/validate-env.js';

// A share between 0 and 1, e.g. 0.03 = 3%
const IsRate = () => applyDecorators(IsNumber(), Min(0), Max(1));
// A duration in milliseconds
const IsMs = () => applyDecorators(IsInt(), Min(0));

/**
 * Settings of the mock carrier
 *
 * Every value comes from an environment variable and is required, except
 * CARRIER_PORT. .env.example has the task's numbers.
 */
export class CarrierEnv {
  @IsInt()
  @IsPositive()
  CARRIER_PORT: number = 5002;

  @IsUrl({ require_tld: false })
  CARRIER_GATEWAY_URL: string;

  @IsString()
  @IsNotEmpty()
  DLR_SECRET: string;

  @IsMs()
  CARRIER_RESPONSE_MIN_MS: number;

  @IsMs()
  CARRIER_RESPONSE_MAX_MS: number;

  @IsInt()
  @IsPositive()
  CARRIER_RATE_LIMIT_PER_SECOND: number;

  @IsRate()
  CARRIER_503_RATE: number;

  @IsRate()
  CARRIER_400_RATE: number;

  @IsRate()
  CARRIER_TIMEOUT_RATE: number;

  @IsMs()
  CARRIER_TIMEOUT_MS: number;

  @IsMs()
  CARRIER_DLR_MIN_MS: number;

  @IsMs()
  CARRIER_DLR_MAX_MS: number;

  @IsRate()
  CARRIER_DLR_DELIVERED_RATE: number;

  @IsRate()
  CARRIER_DLR_UNDELIVERED_RATE: number;

  @IsRate()
  CARRIER_DLR_DUPLICATE_RATE: number;

  @IsRate()
  CARRIER_DLR_EARLY_RATE: number;
}

// Used by ConfigModule: throws on startup when a variable is missing or invalid.
export const validateCarrierEnv = validateEnvWith(CarrierEnv);
