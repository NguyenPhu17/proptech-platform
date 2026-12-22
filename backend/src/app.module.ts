import { BullModule } from '@nestjs/bullmq';
import { Module, RequestMethod } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { randomUUID } from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import { LoggerModule } from 'nestjs-pino';
import pino from 'pino';
import { AuthModule } from './auth/auth.module';
import { BillingModule } from './billing/billing.module';
import { buildRedisConnectionOptions } from './billing/billing.service';
import { BuildingsModule } from './buildings/buildings.module';
import { ContractsModule } from './contracts/contracts.module';
import { FilesModule } from './files/files.module';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { RolesGuard } from './common/guards/roles.guard';
import { AuditLoggerModule } from './common/logger/audit-logger.module';
import { LogLevel, validateEnv } from './config/env.validation';
import { HealthModule } from './health/health.module';
import { InvoicesModule } from './invoices/invoices.module';
import { MeterReadingsModule } from './meter-readings/meter-readings.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PrismaModule } from './prisma/prisma.module';
import { RoomsModule } from './rooms/rooms.module';
import { TicketsModule } from './tickets/tickets.module';
import { UsersModule } from './users/users.module';

const REQUEST_ID_HEADER = 'x-request-id';
const MAX_REQUEST_ID_LENGTH = 128;

function resolveRequestId(req: IncomingMessage, res: ServerResponse): string {
  const headerValue = req.headers[REQUEST_ID_HEADER];
  const rawId = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  const trimmed = typeof rawId === 'string' ? rawId.trim() : '';
  const requestId =
    trimmed.length > 0 && trimmed.length <= MAX_REQUEST_ID_LENGTH
      ? trimmed
      : randomUUID();
  res.setHeader(REQUEST_ID_HEADER, requestId);
  return requestId;
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
    }),
    LoggerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        forRoutes: [{ path: '{*path}', method: RequestMethod.ALL }],
        pinoHttp: {
          level: configService.get<LogLevel>('LOG_LEVEL', LogLevel.Info),
          base: { service: 'proptech-backend' },
          timestamp: pino.stdTimeFunctions.isoTime,
          formatters: {
            level: (label: string) => ({ level: label }),
          },
          redact: {
            paths: [
              'req.headers.authorization',
              'req.headers.cookie',
              'res.headers["set-cookie"]',
            ],
            remove: true,
          },
          genReqId: resolveRequestId,
          customProps: (req: IncomingMessage) => ({
            requestId: req.id,
          }),
        },
      }),
    }),
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        connection: buildRedisConnectionOptions(configService),
      }),
    }),
    AuditLoggerModule,
    PrismaModule,
    HealthModule,
    AuthModule,
    BuildingsModule,
    RoomsModule,
    ContractsModule,
    MeterReadingsModule,
    BillingModule,
    InvoicesModule,
    NotificationsModule,
    FilesModule,
    TicketsModule,
    UsersModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
  ],
})
export class AppModule {}
