import { InjectQueue } from '@nestjs/bullmq';
import {
  Controller,
  Get,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { BILLING_QUEUE_NAME } from '../billing/billing.service';
import { Public } from '../common/decorators/public.decorator';
import { PrismaService } from '../prisma/prisma.service';

export type DependencyStatus = 'up' | 'down';

interface PingableRedisClient {
  ping(): Promise<string>;
}

export interface HealthResponse {
  status: 'ok' | 'error';
  service: string;
  database: DependencyStatus;
  redis: DependencyStatus;
  timestamp: string;
  uptimeSeconds: number;
}

const REDIS_PING_TIMEOUT_MS = 2000;

@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(BILLING_QUEUE_NAME)
    private readonly billingQueue: Queue,
  ) {}

  @Get()
  async check(): Promise<HealthResponse> {
    const [database, redis] = await Promise.all([
      this.checkDatabase(),
      this.checkRedis(),
    ]);

    const response: HealthResponse = {
      status: database === 'up' && redis === 'up' ? 'ok' : 'error',
      service: 'proptech-backend',
      database,
      redis,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    };

    if (response.status === 'error') {
      throw new ServiceUnavailableException(response);
    }

    return response;
  }

  private async checkDatabase(): Promise<DependencyStatus> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return 'up';
    } catch {
      return 'down';
    }
  }

  private async checkRedis(): Promise<DependencyStatus> {
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      const pingPromise = this.billingQueue.client
        .then((client) => {
          const pingable = client as unknown as Partial<PingableRedisClient>;
          if (typeof pingable.ping !== 'function') {
            return 'ERROR';
          }
          return pingable.ping();
        })
        .then(
          (result): DependencyStatus => (result === 'PONG' ? 'up' : 'down'),
        )
        .catch((): DependencyStatus => 'down');

      const timeoutPromise = new Promise<DependencyStatus>((resolve) => {
        timer = setTimeout(() => resolve('down'), REDIS_PING_TIMEOUT_MS);
      });

      return await Promise.race([pingPromise, timeoutPromise]);
    } catch {
      return 'down';
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
