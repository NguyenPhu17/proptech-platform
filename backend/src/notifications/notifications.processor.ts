import { Processor, WorkerHost } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import {
  InvoiceStatus,
  NotificationChannel,
  NotificationStatus,
} from '@prisma/client';
import { Job } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import { PrismaService } from '../prisma/prisma.service';
import {
  NOTIFICATIONS_QUEUE_NAME,
  NotificationJobData,
  NotificationReason,
  NotificationsService,
  PAYMENT_REMINDER_SCAN_JOB_NAME,
  SEND_NOTIFICATION_JOB_NAME,
  SendNotificationJobData,
} from './notifications.service';
import { TelegramProvider } from './providers/telegram.provider';

const MILLISECONDS_PER_DAY = 86_400_000;

const REASON_LABELS: Record<NotificationReason, string> = {
  INVOICE_CREATED: 'New Invoice Issued',
  DUE_SOON: 'Payment Due Soon',
  OVERDUE: 'Payment Overdue',
};

export interface ReminderScanResult {
  jobId: string;
  markedOverdueCount: number;
  dueSoonCount: number;
  overdueCount: number;
  enqueuedJobsCount: number;
  failedEnqueueCount: number;
  durationMs: number;
}

@Processor(NOTIFICATIONS_QUEUE_NAME)
export class NotificationsProcessor extends WorkerHost {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly notificationsService: NotificationsService,
    private readonly telegramProvider: TelegramProvider,
    private readonly logger: PinoLogger,
  ) {
    super();
    this.logger.setContext(NotificationsProcessor.name);
  }

  async process(
    job: Job<NotificationJobData>,
  ): Promise<ReminderScanResult | void> {
    if (job.name === SEND_NOTIFICATION_JOB_NAME) {
      await this.handleSendNotification(job as Job<SendNotificationJobData>);
      return;
    }

    if (job.name === PAYMENT_REMINDER_SCAN_JOB_NAME) {
      return this.handleReminderScan(job);
    }

    this.logger.warn(
      {
        logType: 'notification_job',
        jobId: String(job.id ?? 'unknown'),
        jobName: job.name,
        status: 'SKIPPED',
        skipReason: 'unknown_job_name',
      },
      'notification_unknown_job',
    );
  }

  private async handleSendNotification(
    job: Job<SendNotificationJobData>,
  ): Promise<void> {
    const jobId = String(job.id ?? 'unknown');
    const attempt = (job.attemptsMade ?? 0) + 1;
    const { invoiceId, channel, reason } = job.data;

    if (channel !== NotificationChannel.TELEGRAM) {
      this.logger.warn(
        {
          logType: 'notification_job',
          jobId,
          invoiceId,
          channel,
          status: 'SKIPPED',
          attempt,
          reason,
          skipReason: 'unsupported_channel',
        },
        'notification_skipped',
      );
      return;
    }

    const invoice = await this.prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: {
        id: true,
        billingMonth: true,
        totalAmount: true,
        dueDate: true,
        status: true,
        room: {
          select: {
            code: true,
            building: {
              select: {
                name: true,
              },
            },
          },
        },
        contract: {
          select: {
            tenant: {
              select: {
                fullName: true,
                telegramChatId: true,
              },
            },
          },
        },
      },
    });

    if (!invoice) {
      this.logger.warn(
        {
          logType: 'notification_job',
          jobId,
          invoiceId,
          channel,
          status: 'SKIPPED',
          attempt,
          reason,
          skipReason: 'invoice_not_found',
        },
        'notification_skipped',
      );
      return;
    }

    if (
      invoice.status === InvoiceStatus.PAID ||
      invoice.status === InvoiceStatus.CANCELLED
    ) {
      this.logger.info(
        {
          logType: 'notification_job',
          jobId,
          invoiceId,
          channel,
          status: 'SKIPPED',
          attempt,
          reason,
          invoiceStatus: invoice.status,
          skipReason: 'invoice_not_payable',
        },
        'notification_skipped',
      );
      return;
    }

    const tenant = invoice.contract.tenant;
    const recipient = tenant.telegramChatId?.trim() ?? '';

    if (!recipient) {
      this.logger.info(
        {
          logType: 'notification_job',
          jobId,
          invoiceId,
          channel,
          status: 'SKIPPED',
          attempt,
          reason,
          skipReason: 'missing_telegram_chat_id',
        },
        'notification_skipped',
      );
      return;
    }

    const reasonLabel = REASON_LABELS[reason];
    const roomLabel = `${invoice.room.building.name} - ${invoice.room.code}`;
    const dueDateStr = invoice.dueDate.toISOString().slice(0, 10);
    const totalAmountStr = invoice.totalAmount.toFixed(2);
    const body = [
      `Hello ${tenant.fullName},`,
      '',
      `Reminder: ${reasonLabel}`,
      `Room: ${roomLabel}`,
      `Billing Month: ${invoice.billingMonth}`,
      `Total Amount: ${totalAmountStr} VND`,
      `Due Date: ${dueDateStr}`,
      `Status: ${invoice.status}`,
      '',
      'Please arrange payment before the due date. Thank you.',
    ].join('\n');

    const sentAt = new Date();
    try {
      await this.telegramProvider.sendMessage(recipient, body);

      await this.prisma.notificationLog.create({
        data: {
          invoiceId,
          channel,
          recipient,
          status: NotificationStatus.SENT,
          errorMessage: null,
          sentAt,
        },
      });

      this.logger.info(
        {
          logType: 'notification_job',
          jobId,
          invoiceId,
          channel,
          status: NotificationStatus.SENT,
          attempt,
          reason,
          recipient,
        },
        'notification_sent',
      );
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      await this.prisma.notificationLog.create({
        data: {
          invoiceId,
          channel,
          recipient,
          status: NotificationStatus.FAILED,
          errorMessage,
          sentAt,
        },
      });

      this.logger.error(
        {
          logType: 'notification_job',
          jobId,
          invoiceId,
          channel,
          status: NotificationStatus.FAILED,
          attempt,
          reason,
          recipient,
          errorMessage,
        },
        'notification_send_failed',
      );

      throw error;
    }
  }

  private async handleReminderScan(
    job: Job<NotificationJobData>,
  ): Promise<ReminderScanResult> {
    const startedAt = Date.now();
    const jobId = String(job.id ?? 'unknown');
    const now = new Date();
    const startOfTodayUtc = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const reminderDaysBeforeDue = this.configService.get<number>(
      'REMINDER_DAYS_BEFORE_DUE',
      3,
    );
    const dueSoonLimitUtc = new Date(
      startOfTodayUtc.getTime() + reminderDaysBeforeDue * MILLISECONDS_PER_DAY,
    );

    const overdueUpdate = await this.prisma.invoice.updateMany({
      where: {
        status: InvoiceStatus.PENDING,
        dueDate: { lt: startOfTodayUtc },
      },
      data: { status: InvoiceStatus.OVERDUE },
    });

    const invoicesToNotify = await this.prisma.invoice.findMany({
      where: {
        OR: [
          {
            status: InvoiceStatus.PENDING,
            dueDate: {
              gte: startOfTodayUtc,
              lte: dueSoonLimitUtc,
            },
          },
          {
            status: InvoiceStatus.OVERDUE,
          },
        ],
      },
      select: {
        id: true,
        billingMonth: true,
        status: true,
        contract: {
          select: {
            tenant: {
              select: {
                telegramChatId: true,
              },
            },
          },
        },
      },
      orderBy: { dueDate: 'asc' },
    });

    let dueSoonCount = 0;
    let overdueCount = 0;
    let enqueuedJobsCount = 0;
    let failedEnqueueCount = 0;

    for (const invoice of invoicesToNotify) {
      const reason: NotificationReason =
        invoice.status === InvoiceStatus.OVERDUE ? 'OVERDUE' : 'DUE_SOON';
      if (reason === 'OVERDUE') {
        overdueCount += 1;
      } else {
        dueSoonCount += 1;
      }

      try {
        const result =
          await this.notificationsService.enqueueInvoiceNotifications({
            invoiceId: invoice.id,
            billingMonth: invoice.billingMonth,
            reason,
            tenantTelegramChatId: invoice.contract.tenant.telegramChatId,
          });
        enqueuedJobsCount += result.enqueuedChannels.length;
      } catch (error: unknown) {
        failedEnqueueCount += 1;
        this.logger.error(
          {
            logType: 'notification_reminder_scan',
            jobId,
            invoiceId: invoice.id,
            reason,
            status: 'FAILED',
            errorMessage:
              error instanceof Error ? error.message : String(error),
          },
          'notification_reminder_enqueue_failed',
        );
      }
    }

    const durationMs = Date.now() - startedAt;
    const summary: ReminderScanResult = {
      jobId,
      markedOverdueCount: overdueUpdate.count,
      dueSoonCount,
      overdueCount,
      enqueuedJobsCount,
      failedEnqueueCount,
      durationMs,
    };

    this.logger.info(
      {
        logType: 'notification_reminder_scan',
        ...summary,
        reminderDaysBeforeDue,
        status: 'COMPLETED',
      },
      'notification_reminder_scan_completed',
    );

    return summary;
  }
}
