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

@Injectable()
export class BillingService implements OnModuleDestroy {
  private queueEvents?: QueueEvents;

  constructor(
    @InjectQueue(BILLING_QUEUE_NAME)
    private readonly billingQueue: Queue<BillingJobData, BillingJobResult>,
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly auditLogger: AuditLoggerService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    if (this.queueEvents) {
      await this.queueEvents.close();
      this.queueEvents = undefined;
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
      const result = await job.waitUntilFinished(
        this.getQueueEvents(),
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

  private getQueueEvents(): QueueEvents {
    if (!this.queueEvents) {
      this.queueEvents = new QueueEvents(BILLING_QUEUE_NAME, {
        connection: buildRedisConnectionOptions(this.configService),
      });
    }
    return this.queueEvents;
  }

  private isWaitTimeoutError(error: unknown): boolean {
    return (
      error instanceof Error &&
      error.message.toLowerCase().includes('timed out')
    );
  }
}
