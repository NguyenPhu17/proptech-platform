import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';

function buildCorsOptions(rawOrigin: string): {
  origin: string | string[] | boolean;
  credentials: boolean;
} {
  const trimmed = rawOrigin.trim();
  if (trimmed === '*') {
    return { origin: '*', credentials: false };
  }

  const origins = trimmed
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  if (origins.length === 0) {
    return { origin: false, credentials: false };
  }

  if (origins.includes('*')) {
    return { origin: '*', credentials: false };
  }

  return {
    origin: origins.length === 1 ? origins[0] : origins,
    credentials: true,
  };
}

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const logger = app.get(Logger);
  app.useLogger(logger);

  const configService = app.get(ConfigService);
  const port = configService.getOrThrow<number>('PORT');
  const corsOrigin = configService.getOrThrow<string>('CORS_ORIGIN');

  app.setGlobalPrefix('api');
  app.enableCors(buildCorsOptions(corsOrigin));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.enableShutdownHooks();

  await app.listen(port);
  logger.log({ port, action: 'server.started', status: 'SUCCESS' });
}

void bootstrap();
