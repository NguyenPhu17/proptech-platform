import 'reflect-metadata';
import { Environment, LogLevel, validateEnv } from './env.validation';

describe('validateEnv', () => {
  const baseValidEnv = {
    CORS_ORIGIN: 'http://localhost:5173',
    DATABASE_URL:
      'postgresql://proptech:password@localhost:5432/proptech_dev?schema=public',
    JWT_SECRET: 'test-jwt-secret-key',
  };

  it('applies defaults for NODE_ENV, PORT, LOG_LEVEL, and JWT_EXPIRES_IN', () => {
    const result = validateEnv(baseValidEnv);

    expect(result.NODE_ENV).toBe(Environment.Development);
    expect(result.PORT).toBe(3000);
    expect(result.LOG_LEVEL).toBe(LogLevel.Info);
    expect(result.CORS_ORIGIN).toBe('http://localhost:5173');
    expect(result.DATABASE_URL).toBe(baseValidEnv.DATABASE_URL);
    expect(result.JWT_SECRET).toBe(baseValidEnv.JWT_SECRET);
    expect(result.JWT_EXPIRES_IN).toBe('1d');
  });

  it('parses valid explicit values', () => {
    const result = validateEnv({
      NODE_ENV: 'production',
      PORT: '8080',
      LOG_LEVEL: 'warn',
      CORS_ORIGIN: 'https://app.example.com',
      DATABASE_URL: baseValidEnv.DATABASE_URL,
      JWT_SECRET: 'prod-secret',
      JWT_EXPIRES_IN: '2h',
    });

    expect(result.NODE_ENV).toBe(Environment.Production);
    expect(result.PORT).toBe(8080);
    expect(result.LOG_LEVEL).toBe(LogLevel.Warn);
    expect(result.CORS_ORIGIN).toBe('https://app.example.com');
    expect(result.JWT_SECRET).toBe('prod-secret');
    expect(result.JWT_EXPIRES_IN).toBe('2h');
  });

  it('rejects missing required fields', () => {
    expect(() => validateEnv({})).toThrow('Environment validation failed');
    expect(() =>
      validateEnv({
        CORS_ORIGIN: baseValidEnv.CORS_ORIGIN,
        DATABASE_URL: baseValidEnv.DATABASE_URL,
      }),
    ).toThrow('JWT_SECRET');
    expect(() =>
      validateEnv({
        CORS_ORIGIN: baseValidEnv.CORS_ORIGIN,
        DATABASE_URL: baseValidEnv.DATABASE_URL,
        JWT_SECRET: '',
      }),
    ).toThrow('JWT_SECRET');
  });

  it('rejects invalid PORT and LOG_LEVEL', () => {
    expect(() => validateEnv({ ...baseValidEnv, PORT: '70000' })).toThrow(
      'Environment validation failed',
    );

    expect(() => validateEnv({ ...baseValidEnv, PORT: 'abc' })).toThrow(
      'Environment validation failed',
    );

    expect(() =>
      validateEnv({ ...baseValidEnv, LOG_LEVEL: 'verbose' }),
    ).toThrow('Environment validation failed');
  });
});
