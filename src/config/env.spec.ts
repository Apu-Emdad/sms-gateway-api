import { validateEnv } from './env.js';

const validEnv = {
  DATABASE_URL: 'postgresql://admin:admin@localhost:5433/sms_gateway',
  REDIS_HOST: 'localhost',
  REDIS_PORT: '6381',
};

describe('validateEnv', () => {
  it('parses valid variables and applies defaults', () => {
    expect(validateEnv(validEnv)).toEqual({
      NODE_ENV: 'development',
      PORT: 5000,
      DATABASE_URL: validEnv.DATABASE_URL,
      REDIS_HOST: 'localhost',
      REDIS_PORT: 6381,
      REDIS_DB: 0,
      WEB_ORIGIN: 'http://localhost:5001',
    });
  });

  it('rejects an invalid WEB_ORIGIN', () => {
    expect(() => validateEnv({ ...validEnv, WEB_ORIGIN: 'not a url' })).toThrow(
      /WEB_ORIGIN/,
    );
  });

  it('throws and names every missing variable', () => {
    expect(() => validateEnv({})).toThrow(
      /DATABASE_URL[\s\S]*REDIS_HOST[\s\S]*REDIS_PORT/,
    );
  });

  it('rejects a non-postgres DATABASE_URL', () => {
    expect(() =>
      validateEnv({ ...validEnv, DATABASE_URL: 'mysql://localhost/db' }),
    ).toThrow(/DATABASE_URL/);
  });

  it('accepts a Redis database number from 0 to 15', () => {
    expect(validateEnv({ ...validEnv, REDIS_DB: '1' }).REDIS_DB).toBe(1);
  });

  it('rejects a Redis database number above 15', () => {
    expect(() => validateEnv({ ...validEnv, REDIS_DB: '16' })).toThrow(
      /REDIS_DB/,
    );
  });

  it('rejects a non-numeric port', () => {
    expect(() => validateEnv({ ...validEnv, REDIS_PORT: 'abc' })).toThrow(
      /REDIS_PORT/,
    );
  });
});
