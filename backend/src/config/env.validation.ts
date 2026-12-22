import { Transform, plainToInstance } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  Min,
  MinLength,
  validateSync,
} from 'class-validator';

export enum Environment {
  Development = 'development',
  Test = 'test',
  Production = 'production',
}

export enum LogLevel {
  Fatal = 'fatal',
  Error = 'error',
  Warn = 'warn',
  Info = 'info',
  Debug = 'debug',
  Trace = 'trace',
  Silent = 'silent',
}

export class EnvironmentVariables {
  @Transform(({ value }) =>
    value === undefined || value === '' ? Environment.Development : value,
  )
  @IsEnum(Environment)
  NODE_ENV: Environment = Environment.Development;

  @Transform(({ value }) =>
    value === undefined || value === '' ? 3000 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT = 3000;

  @Transform(({ value }) =>
    value === undefined || value === '' ? LogLevel.Info : value,
  )
  @IsEnum(LogLevel)
  LOG_LEVEL: LogLevel = LogLevel.Info;

  @IsString()
  @IsNotEmpty()
  CORS_ORIGIN!: string;

  @IsString()
  @IsNotEmpty()
  DATABASE_URL!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(32)
  JWT_SECRET!: string;

  @Transform(({ value }) =>
    value === undefined || value === '' ? '1d' : value,
  )
  @IsString()
  @IsNotEmpty()
  JWT_EXPIRES_IN = '1d';

  @IsString()
  @IsNotEmpty()
  MINIO_ENDPOINT!: string;

  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined || value === null || value === '') {
      return undefined;
    }
    return typeof value === 'string' ? value.trim() : value;
  })
  @IsOptional()
  @IsUrl({
    require_tld: false,
    require_protocol: true,
    protocols: ['http', 'https'],
  })
  MINIO_PUBLIC_URL?: string;

  @Transform(({ value }) =>
    value === undefined || value === '' ? 9000 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(65535)
  MINIO_PORT = 9000;

  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined || value === '') {
      return false;
    }
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized === 'true') {
        return true;
      }
      if (normalized === 'false') {
        return false;
      }
    }
    return value;
  })
  @IsBoolean()
  MINIO_USE_SSL = false;

  @IsString()
  @IsNotEmpty()
  MINIO_ACCESS_KEY!: string;

  @IsString()
  @IsNotEmpty()
  MINIO_SECRET_KEY!: string;

  @IsString()
  @IsNotEmpty()
  MINIO_BUCKET!: string;

  @Transform(({ value }) =>
    value === undefined || value === '' ? 'localhost' : value,
  )
  @IsString()
  @IsNotEmpty()
  REDIS_HOST = 'localhost';

  @Transform(({ value }) =>
    value === undefined || value === '' ? 6379 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(65535)
  REDIS_PORT = 6379;

  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined || value === null || value === '') {
      return undefined;
    }
    return value;
  })
  @IsOptional()
  @IsString()
  REDIS_PASSWORD?: string;

  @Transform(({ value }) =>
    value === undefined || value === '' ? '0 2 1 * *' : value,
  )
  @IsString()
  @IsNotEmpty()
  @Matches(/^\S+(\s+\S+){4,5}$/, {
    message: 'BILLING_CRON must be a valid 5- or 6-field cron expression',
  })
  BILLING_CRON = '0 2 1 * *';

  @Transform(({ value }) =>
    value === undefined || value === '' ? 0 : Number(value),
  )
  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0)
  DEFAULT_SERVICE_FEE = 0;

  @Transform(({ value }) =>
    value === undefined || value === '' ? 7 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(90)
  INVOICE_DUE_DAYS = 7;

  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined || value === null || value === '') {
      return undefined;
    }
    return typeof value === 'string' ? value.trim() : value;
  })
  @IsOptional()
  @IsString()
  TELEGRAM_BOT_TOKEN?: string;

  @Transform(({ value }) =>
    value === undefined || value === '' ? '0 8 * * *' : value,
  )
  @IsString()
  @IsNotEmpty()
  @Matches(/^\S+(\s+\S+){4,5}$/, {
    message: 'REMINDER_CRON must be a valid 5- or 6-field cron expression',
  })
  REMINDER_CRON = '0 8 * * *';

  @Transform(({ value }) =>
    value === undefined || value === '' ? 3 : Number(value),
  )
  @IsInt()
  @Min(0)
  @Max(90)
  REMINDER_DAYS_BEFORE_DUE = 3;
}

export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const validatedConfig = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: false,
  });

  const errors = validateSync(validatedConfig, {
    skipMissingProperties: false,
  });

  if (errors.length > 0) {
    const messages = errors
      .map((error) => Object.values(error.constraints ?? {}).join(', '))
      .filter((message) => message.length > 0);
    throw new Error(`Environment validation failed: ${messages.join('; ')}`);
  }

  return validatedConfig;
}
