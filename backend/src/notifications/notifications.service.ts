import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { NotificationChannel } from '@prisma/client';
import { JobsOptions, Queue } from 'bullmq';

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

@Injectable()
export class NotificationsService {
  constructor(
    @InjectQueue(NOTIFICATIONS_QUEUE_NAME)
    private readonly notificationsQueue: Queue<NotificationJobData>,
  ) {}

  async enqueueInvoiceNotifications(
    input: EnqueueInvoiceNotificationsInput,
  ): Promise<EnqueueInvoiceNotificationsResult> {
    if (
      typeof input.tenantTelegramChatId !== 'string' ||
      input.tenantTelegramChatId.trim().length === 0
    ) {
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

    const job = await this.notificationsQueue.add(
      SEND_NOTIFICATION_JOB_NAME,
      data,
      NOTIFICATION_JOB_OPTIONS,
    );

    return {
      enqueuedChannels: [channel],
      jobIds: [String(job.id ?? 'unknown')],
    };
  }
}
