import 'reflect-metadata';
import { Environment, LogLevel, validateEnv } from './env.validation';

describe('validateEnv', () => {
  const baseValidEnv = {
    CORS_ORIGIN: 'http://localhost:5173',
    DATABASE_URL:
      'postgresql://proptech:password@localhost:5432/proptech_dev?schema=public',
    JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars',
    MINIO_ENDPOINT: 'localhost',
    MINIO_ACCESS_KEY: 'minioadmin',
    MINIO_SECRET_KEY: 'test-minio-secret',
    MINIO_BUCKET: 'proptech-uploads',
  };

  it('applies defaults for NODE_ENV, PORT, LOG_LEVEL, JWT_EXPIRES_IN, and MinIO optionals', () => {
    const result = validateEnv(baseValidEnv);

    expect(result.NODE_ENV).toBe(Environment.Development);
    expect(result.PORT).toBe(3000);
    expect(result.LOG_LEVEL).toBe(LogLevel.Info);
    expect(result.CORS_ORIGIN).toBe('http://localhost:5173');
    expect(result.DATABASE_URL).toBe(baseValidEnv.DATABASE_URL);
    expect(result.JWT_SECRET).toBe(baseValidEnv.JWT_SECRET);
    expect(result.JWT_EXPIRES_IN).toBe('1d');
    expect(result.MINIO_ENDPOINT).toBe('localhost');
    expect(result.MINIO_PUBLIC_URL).toBeUndefined();
    expect(result.MINIO_PORT).toBe(9000);
    expect(result.MINIO_USE_SSL).toBe(false);
    expect(result.MINIO_ACCESS_KEY).toBe('minioadmin');
    expect(result.MINIO_SECRET_KEY).toBe('test-minio-secret');
    expect(result.MINIO_BUCKET).toBe('proptech-uploads');
    expect(result.REDIS_HOST).toBe('localhost');
    expect(result.REDIS_PORT).toBe(6379);
    expect(result.REDIS_PASSWORD).toBeUndefined();
    expect(result.BILLING_CRON).toBe('0 2 1 * *');
    expect(result.DEFAULT_SERVICE_FEE).toBe(0);
    expect(result.INVOICE_DUE_DAYS).toBe(7);
  });

  it('treats empty REDIS_PASSWORD as undefined', () => {
    const result = validateEnv({
      ...baseValidEnv,
      REDIS_PASSWORD: '',
    });

    expect(result.REDIS_PASSWORD).toBeUndefined();
  });

  it('parses valid explicit values', () => {
    const result = validateEnv({
      NODE_ENV: 'production',
      PORT: '8080',
      LOG_LEVEL: 'warn',
      CORS_ORIGIN: 'https://app.example.com',
      DATABASE_URL: baseValidEnv.DATABASE_URL,
      JWT_SECRET: 'prod-secret-key-with-at-least-32-characters',
      JWT_EXPIRES_IN: '2h',
      MINIO_ENDPOINT: 'minio',
      MINIO_PUBLIC_URL: 'https://files.example.com',
      MINIO_PORT: '9443',
      MINIO_USE_SSL: 'true',
      MINIO_ACCESS_KEY: 'prod-key',
      MINIO_SECRET_KEY: 'prod-secret-key',
      MINIO_BUCKET: 'prod-uploads',
      REDIS_HOST: 'redis',
      REDIS_PORT: '6380',
      REDIS_PASSWORD: 'redis-secret-password',
      BILLING_CRON: '30 1 2 * *',
      DEFAULT_SERVICE_FEE: '150000',
      INVOICE_DUE_DAYS: '10',
    });

    expect(result.NODE_ENV).toBe(Environment.Production);
    expect(result.PORT).toBe(8080);
    expect(result.LOG_LEVEL).toBe(LogLevel.Warn);
    expect(result.CORS_ORIGIN).toBe('https://app.example.com');
    expect(result.JWT_SECRET).toBe(
      'prod-secret-key-with-at-least-32-characters',
    );
    expect(result.JWT_EXPIRES_IN).toBe('2h');
    expect(result.MINIO_ENDPOINT).toBe('minio');
    expect(result.MINIO_PUBLIC_URL).toBe('https://files.example.com');
    expect(result.MINIO_PORT).toBe(9443);
    expect(result.MINIO_USE_SSL).toBe(true);
    expect(result.MINIO_ACCESS_KEY).toBe('prod-key');
    expect(result.MINIO_SECRET_KEY).toBe('prod-secret-key');
    expect(result.MINIO_BUCKET).toBe('prod-uploads');
    expect(result.REDIS_HOST).toBe('redis');
    expect(result.REDIS_PORT).toBe(6380);
    expect(result.REDIS_PASSWORD).toBe('redis-secret-password');
    expect(result.BILLING_CRON).toBe('30 1 2 * *');
    expect(result.DEFAULT_SERVICE_FEE).toBe(150000);
    expect(result.INVOICE_DUE_DAYS).toBe(10);
  });

  it('rejects missing required fields', () => {
    expect(() => validateEnv({})).toThrow('Environment validation failed');
    expect(() =>
      validateEnv({
        ...baseValidEnv,
        JWT_SECRET: undefined,
      }),
    ).toThrow('JWT_SECRET');
    expect(() =>
      validateEnv({
        ...baseValidEnv,
        JWT_SECRET: '',
      }),
    ).toThrow('JWT_SECRET');
    expect(() =>
      validateEnv({
        ...baseValidEnv,
        JWT_SECRET: 'a'.repeat(31),
      }),
    ).toThrow('JWT_SECRET');
    expect(
      validateEnv({
        ...baseValidEnv,
        JWT_SECRET: 'a'.repeat(32),
      }).JWT_SECRET,
    ).toBe('a'.repeat(32));
    expect(() =>
      validateEnv({
        ...baseValidEnv,
        MINIO_ENDPOINT: '',
      }),
    ).toThrow('MINIO_ENDPOINT');
    expect(() =>
      validateEnv({
        ...baseValidEnv,
        MINIO_SECRET_KEY: '',
      }),
    ).toThrow('MINIO_SECRET_KEY');
    expect(() =>
      validateEnv({
        ...baseValidEnv,
        MINIO_BUCKET: '',
      }),
    ).toThrow('MINIO_BUCKET');
  });

  it('rejects invalid PORT, LOG_LEVEL, and MinIO settings', () => {
    expect(() => validateEnv({ ...baseValidEnv, PORT: '70000' })).toThrow(
      'Environment validation failed',
    );

    expect(() => validateEnv({ ...baseValidEnv, PORT: 'abc' })).toThrow(
      'Environment validation failed',
    );

    expect(() =>
      validateEnv({ ...baseValidEnv, LOG_LEVEL: 'verbose' }),
    ).toThrow('Environment validation failed');

    expect(() => validateEnv({ ...baseValidEnv, MINIO_PORT: '0' })).toThrow(
      'Environment validation failed',
    );

    expect(() =>
      validateEnv({ ...baseValidEnv, MINIO_USE_SSL: 'yes' }),
    ).toThrow('Environment validation failed');

    expect(() =>
      validateEnv({ ...baseValidEnv, MINIO_PUBLIC_URL: 'not-a-url' }),
    ).toThrow('Environment validation failed');

    expect(() => validateEnv({ ...baseValidEnv, REDIS_PORT: '70000' })).toThrow(
      'Environment validation failed',
    );

    expect(() =>
      validateEnv({ ...baseValidEnv, BILLING_CRON: 'invalid-cron' }),
    ).toThrow('Environment validation failed');

    expect(() =>
      validateEnv({ ...baseValidEnv, DEFAULT_SERVICE_FEE: '-1' }),
    ).toThrow('Environment validation failed');

    expect(() =>
      validateEnv({ ...baseValidEnv, INVOICE_DUE_DAYS: '0' }),
    ).toThrow('Environment validation failed');
  });
});
