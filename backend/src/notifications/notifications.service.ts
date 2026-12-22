import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotificationChannel } from '@prisma/client';
import { JobsOptions, Queue } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';

export const NOTIFICATIONS_QUEUE_NAME = 'notifications';
export const SEND_NOTIFICATION_JOB_NAME = 'send-notification';
export const PAYMENT_REMINDER_SCAN_JOB_NAME = 'scan-payment-reminders';
export const REMINDER_SCHEDULER_ID = 'daily-payment-reminder-scan';

export const NOTIFICATION_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 2000,
  },
  removeOnComplete: 100,
  removeOnFail: 200,
};

export type NotificationReason = 'INVOICE_CREATED' | 'DUE_SOON' | 'OVERDUE';

export interface SendNotificationJobData {
  invoiceId: string;
  channel: NotificationChannel;
  reason: NotificationReason;
  billingMonth?: string;
}

export interface ReminderScanJobData {
  source: 'scheduled' | 'manual';
}

export type NotificationJobData = SendNotificationJobData | ReminderScanJobData;

export interface EnqueueInvoiceNotificationsInput {
  invoiceId: string;
  reason: NotificationReason;
  billingMonth?: string;
  tenantTelegramChatId?: string | null;
}

export interface EnqueueInvoiceNotificationsResult {
  enqueuedChannels: NotificationChannel[];
  jobIds: string[];
}

export function formatDateKeyUtc(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function buildNotificationJobId(
  invoiceId: string,
  reason: NotificationReason,
  referenceDate: Date = new Date(),
): string {
  if (reason === 'INVOICE_CREATED') {
    return `invoice-created-${invoiceId}`;
  }
  return `reminder-${invoiceId}-${reason}-${formatDateKeyUtc(referenceDate)}`;
}

@Injectable()
export class NotificationsService {
  constructor(
    @InjectQueue(NOTIFICATIONS_QUEUE_NAME)
    private readonly notificationsQueue: Queue<NotificationJobData>,
    private readonly configService: ConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(NotificationsService.name);
  }

  async enqueueInvoiceNotifications(
    input: EnqueueInvoiceNotificationsInput,
  ): Promise<EnqueueInvoiceNotificationsResult> {
    if (
      typeof input.tenantTelegramChatId !== 'string' ||
      input.tenantTelegramChatId.trim().length === 0
    ) {
      return { enqueuedChannels: [], jobIds: [] };
    }

    const telegramBotToken = this.configService
      .get<string>('TELEGRAM_BOT_TOKEN')
      ?.trim();
    if (!telegramBotToken) {
      this.logger.warn(
        {
          logType: 'notification_enqueue',
          invoiceId: input.invoiceId,
          channel: NotificationChannel.TELEGRAM,
          reason: input.reason,
          status: 'SKIPPED',
          skipReason: 'telegram_bot_token_missing',
        },
        'notification_enqueue_skipped',
      );
      return { enqueuedChannels: [], jobIds: [] };
    }

    const channel = NotificationChannel.TELEGRAM;
    const data: SendNotificationJobData = {
      invoiceId: input.invoiceId,
      channel,
      reason: input.reason,
      ...(input.billingMonth !== undefined
        ? { billingMonth: input.billingMonth }
        : {}),
    };
    const jobId = buildNotificationJobId(input.invoiceId, input.reason);

    const job = await this.notificationsQueue.add(
      SEND_NOTIFICATION_JOB_NAME,
      data,
      {
        ...NOTIFICATION_JOB_OPTIONS,
        jobId,
      },
    );

    return {
      enqueuedChannels: [channel],
      jobIds: [String(job.id ?? jobId)],
    };
  }
}
