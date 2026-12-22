import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import {
  NOTIFICATIONS_QUEUE_NAME,
  NotificationJobData,
  PAYMENT_REMINDER_SCAN_JOB_NAME,
  REMINDER_SCHEDULER_ID,
} from './notifications.service';

@Injectable()
export class NotificationsScheduler implements OnModuleInit {
  constructor(
    @InjectQueue(NOTIFICATIONS_QUEUE_NAME)
    private readonly notificationsQueue: Queue<NotificationJobData>,
    private readonly configService: ConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(NotificationsScheduler.name);
  }

  async onModuleInit(): Promise<void> {
    const pattern = this.configService.get<string>(
      'REMINDER_CRON',
      '0 8 * * *',
    );

    await this.notificationsQueue.upsertJobScheduler(
      REMINDER_SCHEDULER_ID,
      { pattern },
      {
        name: PAYMENT_REMINDER_SCAN_JOB_NAME,
        data: { source: 'scheduled' },
        opts: {
          removeOnComplete: 100,
          removeOnFail: 100,
        },
      },
    );

    this.logger.info(
      {
        logType: 'notification_scheduler',
        schedulerId: REMINDER_SCHEDULER_ID,
        queue: NOTIFICATIONS_QUEUE_NAME,
        cron: pattern,
      },
      'notification_scheduler_registered',
    );
  }
}
