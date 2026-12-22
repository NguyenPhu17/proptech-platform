import 'reflect-metadata';
import { Environment, LogLevel, validateEnv } from './env.validation';

describe('validateEnv', () => {
  it('applies defaults for NODE_ENV, PORT, and LOG_LEVEL', () => {
    const result = validateEnv({ CORS_ORIGIN: 'http://localhost:5173' });

    expect(result.NODE_ENV).toBe(Environment.Development);
    expect(result.PORT).toBe(3000);
    expect(result.LOG_LEVEL).toBe(LogLevel.Info);
    expect(result.CORS_ORIGIN).toBe('http://localhost:5173');
  });

  it('parses valid explicit values', () => {
    const result = validateEnv({
      NODE_ENV: 'production',
      PORT: '8080',
      LOG_LEVEL: 'warn',
      CORS_ORIGIN: 'https://app.example.com',
    });

    expect(result.NODE_ENV).toBe(Environment.Production);
    expect(result.PORT).toBe(8080);
    expect(result.LOG_LEVEL).toBe(LogLevel.Warn);
    expect(result.CORS_ORIGIN).toBe('https://app.example.com');
  });

  it('rejects missing CORS_ORIGIN', () => {
    expect(() => validateEnv({})).toThrow('Environment validation failed');
  });

  it('rejects invalid PORT and LOG_LEVEL', () => {
    expect(() =>
      validateEnv({ PORT: '70000', CORS_ORIGIN: 'http://localhost:5173' }),
    ).toThrow('Environment validation failed');

    expect(() =>
      validateEnv({ PORT: 'abc', CORS_ORIGIN: 'http://localhost:5173' }),
    ).toThrow('Environment validation failed');

    expect(() =>
      validateEnv({
        LOG_LEVEL: 'verbose',
        CORS_ORIGIN: 'http://localhost:5173',
      }),
    ).toThrow('Environment validation failed');
  });
});
