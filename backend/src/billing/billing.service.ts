import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { UserRole } from '@prisma/client';
import { Queue, QueueEvents } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { RunBillingDto } from './dto/run-billing.dto';

export const BILLING_QUEUE_NAME = 'billing';
export const BILLING_JOB_NAME = 'generate-invoices';
export const BILLING_SCHEDULER_ID = 'monthly-invoice-generation';

const JOB_WAIT_TIMEOUT_MS = 30_000;

export interface RedisConnectionOptions {
  host: string;
  port: number;
  password?: string;
}

export interface BillingJobData {
  billingMonth?: string;
  buildingId?: string;
  buildingIds?: string[];
  serviceFee?: number;
  triggeredBy?: string | null;
  requestId?: string;
  source: 'manual' | 'scheduled';
}

export interface BillingJobResult {
  jobId: string;
  billingMonth: string;
  createdCount: number;
  skippedCount: number;
  failedCount: number;
  durationMs: number;
}

export interface RunBillingResponse {
  jobId: string;
  billingMonth: string;
  status: 'COMPLETED' | 'QUEUED';
  buildingId: string | null;
  serviceFee: number;
  createdCount?: number;
  skippedCount?: number;
  failedCount?: number;
  durationMs?: number;
}

export function buildRedisConnectionOptions(
  configService: ConfigService,
): RedisConnectionOptions {
  const host = configService.get<string>('REDIS_HOST', 'localhost');
  const port = configService.get<number>('REDIS_PORT', 6379);
  const password = configService.get<string | undefined>('REDIS_PASSWORD');

  const options: RedisConnectionOptions = { host, port };
  if (typeof password === 'string' && password.length > 0) {
    options.password = password;
  }
  return options;
}

export function formatBillingMonth(date: Date = new Date()): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function formatPreviousBillingMonth(date: Date = new Date()): string {
  const previousMonth = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1),
  );
  return formatBillingMonth(previousMonth);
}

export function getBillingMonthDateRange(billingMonth: string): {
  monthStart: Date;
  monthEnd: Date;
} {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(billingMonth);
  if (!match) {
    throw new Error(`Invalid billingMonth format: ${billingMonth}`);
  }
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const monthStart = new Date(Date.UTC(year, monthIndex, 1));
  const monthEnd = new Date(Date.UTC(year, monthIndex + 1, 0));
  return { monthStart, monthEnd };
}

@Injectable()
export class BillingService implements OnModuleDestroy {
  private queueEvents?: QueueEvents;

  constructor(
    @InjectQueue(BILLING_QUEUE_NAME)
    private readonly billingQueue: Queue<BillingJobData, BillingJobResult>,
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly auditLogger: AuditLoggerService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(BillingService.name);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.queueEvents) {
      const queueEvents = this.queueEvents;
      this.queueEvents = undefined;
      await queueEvents.close();
    }
  }

  async runBilling(
    dto: RunBillingDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<RunBillingResponse> {
    if (actor.role !== UserRole.OWNER && actor.role !== UserRole.MANAGER) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'billing.run',
        resource: 'billing',
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          billingMonth: dto.billingMonth,
          reason: 'manager_or_owner_required',
        },
      });
      throw new ForbiddenException(
        'Only OWNER or MANAGER can trigger billing runs',
      );
    }

    let buildingIds: string[] | undefined;

    if (dto.buildingId !== undefined) {
      const building = await this.prisma.building.findUnique({
        where: { id: dto.buildingId },
        select: {
          id: true,
          ownerId: true,
          managers: {
            select: {
              managerId: true,
            },
          },
        },
      });

      if (!building) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'billing.run',
          resource: `buildings/${dto.buildingId}/billing`,
          requestId,
          status: 'FAILURE',
          metadata: {
            billingMonth: dto.billingMonth,
            buildingId: dto.buildingId,
            reason: 'building_not_found',
          },
        });
        throw new NotFoundException('Building not found');
      }

      const hasAccess =
        actor.role === UserRole.OWNER
          ? building.ownerId === actor.id
          : building.managers.some((entry) => entry.managerId === actor.id);

      if (!hasAccess) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'billing.run',
          resource: `buildings/${dto.buildingId}/billing`,
          requestId,
          status: 'DENIED',
          metadata: {
            actorRole: actor.role,
            billingMonth: dto.billingMonth,
            buildingId: dto.buildingId,
            reason: 'building_access_denied',
          },
        });
        throw new ForbiddenException('You do not have access to this building');
      }
    } else {
      const accessibleBuildings = await this.prisma.building.findMany({
        where:
          actor.role === UserRole.OWNER
            ? { ownerId: actor.id }
            : {
                managers: {
                  some: { managerId: actor.id },
                },
              },
        select: { id: true },
      });
      buildingIds = accessibleBuildings.map((building) => building.id);
    }

    const serviceFee =
      dto.serviceFee ??
      this.configService.get<number>('DEFAULT_SERVICE_FEE', 0);

    const jobData: BillingJobData = {
      billingMonth: dto.billingMonth,
      ...(dto.buildingId !== undefined
        ? { buildingId: dto.buildingId }
        : { buildingIds }),
      serviceFee,
      triggeredBy: actor.id,
      requestId,
      source: 'manual',
    };

    const job = await this.billingQueue.add(BILLING_JOB_NAME, jobData, {
      removeOnComplete: 100,
      removeOnFail: 100,
    });

    const jobId = String(job.id ?? 'unknown');
    const resource =
      dto.buildingId !== undefined
        ? `buildings/${dto.buildingId}/billing`
        : 'billing';

    try {
      const queueEvents = await this.getQueueEvents();
      const result = await job.waitUntilFinished(
        queueEvents,
        JOB_WAIT_TIMEOUT_MS,
      );

      this.auditLogger.log({
        userId: actor.id,
        action: 'billing.run',
        resource,
        requestId,
        status: 'SUCCESS',
        metadata: {
          jobId,
          billingMonth: dto.billingMonth,
          buildingId: dto.buildingId ?? null,
          serviceFee,
          jobStatus: 'COMPLETED',
          createdCount: result.createdCount,
          skippedCount: result.skippedCount,
          failedCount: result.failedCount,
          durationMs: result.durationMs,
        },
      });

      return {
        jobId,
        billingMonth: result.billingMonth,
        status: 'COMPLETED',
        buildingId: dto.buildingId ?? null,
        serviceFee,
        createdCount: result.createdCount,
        skippedCount: result.skippedCount,
        failedCount: result.failedCount,
        durationMs: result.durationMs,
      };
    } catch (error: unknown) {
      if (this.isWaitTimeoutError(error)) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'billing.run',
          resource,
          requestId,
          status: 'SUCCESS',
          metadata: {
            jobId,
            billingMonth: dto.billingMonth,
            buildingId: dto.buildingId ?? null,
            serviceFee,
            jobStatus: 'QUEUED',
          },
        });

        return {
          jobId,
          billingMonth: dto.billingMonth,
          status: 'QUEUED',
          buildingId: dto.buildingId ?? null,
          serviceFee,
        };
      }
      throw error;
    }
  }

  private async getQueueEvents(): Promise<QueueEvents> {
    if (!this.queueEvents) {
      const queueEvents = new QueueEvents(BILLING_QUEUE_NAME, {
        connection: buildRedisConnectionOptions(this.configService),
      });
      queueEvents.on('error', (error: unknown) => {
        this.logger.error(
          {
            logType: 'billing_queue_events',
            queue: BILLING_QUEUE_NAME,
            errorMessage:
              error instanceof Error ? error.message : String(error),
          },
          'billing_queue_events_error',
        );
      });
      this.queueEvents = queueEvents;
    }

    try {
      await this.queueEvents.waitUntilReady();
      return this.queueEvents;
    } catch (error: unknown) {
      const failedQueueEvents = this.queueEvents;
      this.queueEvents = undefined;
      await failedQueueEvents.close().catch(() => undefined);
      throw error;
    }
  }

  private isWaitTimeoutError(error: unknown): boolean {
    return (
      error instanceof Error &&
      error.message.toLowerCase().includes('timed out')
    );
  }
}
