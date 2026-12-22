import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import {
  BILLING_JOB_NAME,
  BILLING_QUEUE_NAME,
  BILLING_SCHEDULER_ID,
  BillingJobData,
  BillingJobResult,
} from './billing.service';

@Injectable()
export class BillingScheduler implements OnModuleInit {
  constructor(
    @InjectQueue(BILLING_QUEUE_NAME)
    private readonly billingQueue: Queue<BillingJobData, BillingJobResult>,
    private readonly configService: ConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(BillingScheduler.name);
  }

  async onModuleInit(): Promise<void> {
    const pattern = this.configService.get<string>('BILLING_CRON', '0 2 1 * *');

    await this.billingQueue.upsertJobScheduler(
      BILLING_SCHEDULER_ID,
      { pattern },
      {
        name: BILLING_JOB_NAME,
        data: { source: 'scheduled' },
        opts: {
          removeOnComplete: 100,
          removeOnFail: 100,
        },
      },
    );

    this.logger.info(
      {
        logType: 'billing_scheduler',
        schedulerId: BILLING_SCHEDULER_ID,
        queue: BILLING_QUEUE_NAME,
        cron: pattern,
      },
      'billing_scheduler_registered',
    );
  }
}
