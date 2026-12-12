import 'reflect-metadata';
import { plainToInstance, type ClassConstructor } from 'class-transformer';
import { validateSync } from 'class-validator';

export function validateEnvWith<T extends object>(
  EnvClass: ClassConstructor<T>,
) {
  return (config: Record<string, unknown>): T => {
    const env = plainToInstance(EnvClass, config, {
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
  };
}
