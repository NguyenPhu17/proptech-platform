import {
  Controller,
  Get,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface HealthResponse {
  status: 'ok' | 'error';
  service: string;
  database: 'up' | 'down';
  timestamp: string;
  uptimeSeconds: number;
}

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async check(): Promise<HealthResponse> {
    const baseResponse = {
      service: 'proptech-backend',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    };

    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return {
        status: 'ok',
        ...baseResponse,
        database: 'up',
      };
    } catch {
      throw new ServiceUnavailableException({
        status: 'error',
        ...baseResponse,
        database: 'down',
      });
    }
  }
}
