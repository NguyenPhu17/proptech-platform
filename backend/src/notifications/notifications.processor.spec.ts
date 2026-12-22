import { ConfigService } from '@nestjs/config';
import {
  InvoiceStatus,
  NotificationChannel,
  NotificationStatus,
  Prisma,
} from '@prisma/client';
import { Job, Queue, UnrecoverableError } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsProcessor } from './notifications.processor';
import { NotificationsScheduler } from './notifications.scheduler';
import {
  NOTIFICATION_JOB_OPTIONS,
  NOTIFICATIONS_QUEUE_NAME,
  NotificationJobData,
  NotificationsService,
  PAYMENT_REMINDER_SCAN_JOB_NAME,
  REMINDER_SCHEDULER_ID,
  SEND_NOTIFICATION_JOB_NAME,
  SendNotificationJobData,
  buildNotificationJobId,
} from './notifications.service';
import {
  TelegramConfigError,
  TelegramProvider,
} from './providers/telegram.provider';

describe('NotificationsService', () => {
  const makeLogger = () => ({
    setContext: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  });

  const makeConfig = (token?: string) =>
    ({
      get: jest.fn((key: string) => {
        if (key === 'TELEGRAM_BOT_TOKEN') return token;
        return undefined;
      }),
    }) as unknown as ConfigService;

  it('enqueues TELEGRAM job with deterministic jobId and exponential backoff when tenant has telegramChatId', async () => {
    const add = jest.fn().mockResolvedValueOnce({ id: 'invoice-created-inv-1' });
    const logger = makeLogger();
    const service = new NotificationsService(
      { add } as unknown as Queue<NotificationJobData>,
      makeConfig('bot-token-123'),
      logger as unknown as PinoLogger,
    );

    const result = await service.enqueueInvoiceNotifications({
      invoiceId: 'inv-1',
      billingMonth: '2026-12',
      reason: 'INVOICE_CREATED',
      tenantTelegramChatId: '123456789',
    });

    expect(result.enqueuedChannels).toEqual([NotificationChannel.TELEGRAM]);
    expect(result.jobIds).toEqual(['invoice-created-inv-1']);
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith(
      SEND_NOTIFICATION_JOB_NAME,
      {
        invoiceId: 'inv-1',
        channel: NotificationChannel.TELEGRAM,
        reason: 'INVOICE_CREATED',
        billingMonth: '2026-12',
      },
      expect.objectContaining({
        jobId: 'invoice-created-inv-1',
        attempts: expect.any(Number),
        backoff: expect.objectContaining({
          type: 'exponential',
          delay: expect.any(Number),
        }),
      }),
    );
    expect(NOTIFICATION_JOB_OPTIONS.attempts).toBeGreaterThanOrEqual(2);
    expect(NOTIFICATION_JOB_OPTIONS.backoff).toEqual(
      expect.objectContaining({ type: 'exponential' }),
    );
  });

  it('uses deterministic daily jobId for DUE_SOON and OVERDUE reminders', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-12-22T08:00:00.000Z'));
      const add = jest
        .fn()
        .mockResolvedValueOnce({ id: 'reminder-inv-9-OVERDUE-2026-12-22' });
      const service = new NotificationsService(
        { add } as unknown as Queue<NotificationJobData>,
        makeConfig('bot-token-123'),
        makeLogger() as unknown as PinoLogger,
      );

      await service.enqueueInvoiceNotifications({
        invoiceId: 'inv-9',
        reason: 'OVERDUE',
        tenantTelegramChatId: '123456789',
      });

      expect(add).toHaveBeenCalledWith(
        SEND_NOTIFICATION_JOB_NAME,
        expect.objectContaining({ invoiceId: 'inv-9', reason: 'OVERDUE' }),
        expect.objectContaining({
          jobId: 'reminder-inv-9-OVERDUE-2026-12-22',
        }),
      );
      expect(
        buildNotificationJobId(
          'inv-9',
          'DUE_SOON',
          new Date('2026-12-22T23:59:59.000Z'),
        ),
      ).toBe('reminder-inv-9-DUE_SOON-2026-12-22');
    } finally {
      jest.useRealTimers();
    }
  });

  it('skips enqueue and logs warning once when TELEGRAM_BOT_TOKEN is missing or empty', async () => {
    const add = jest.fn();
    const logger = makeLogger();
    const service = new NotificationsService(
      { add } as unknown as Queue<NotificationJobData>,
      makeConfig('   '),
      logger as unknown as PinoLogger,
    );

    const result = await service.enqueueInvoiceNotifications({
      invoiceId: 'inv-3',
      reason: 'OVERDUE',
      tenantTelegramChatId: '123456789',
    });

    expect(result.enqueuedChannels).toEqual([]);
    expect(result.jobIds).toEqual([]);
    expect(add).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        invoiceId: 'inv-3',
        status: 'SKIPPED',
        skipReason: 'telegram_bot_token_missing',
      }),
      'notification_enqueue_skipped',
    );
  });

  it('does not enqueue any job when tenant has no telegramChatId', async () => {
    const add = jest.fn();
    const service = new NotificationsService(
      { add } as unknown as Queue<NotificationJobData>,
      makeConfig('bot-token-123'),
      makeLogger() as unknown as PinoLogger,
    );

    const result = await service.enqueueInvoiceNotifications({
      invoiceId: 'inv-2',
      reason: 'DUE_SOON',
      tenantTelegramChatId: null,
    });

    expect(result.enqueuedChannels).toEqual([]);
    expect(result.jobIds).toEqual([]);
    expect(add).not.toHaveBeenCalled();
  });
});

describe('NotificationsProcessor', () => {
  let processor: NotificationsProcessor;
  let prisma: {
    invoice: {
      findUnique: jest.Mock;
      updateMany: jest.Mock;
      findMany: jest.Mock;
    };
    notificationLog: {
      create: jest.Mock;
      findMany: jest.Mock;
    };
  };
  let configService: { get: jest.Mock };
  let notificationsService: { enqueueInvoiceNotifications: jest.Mock };
  let telegramProvider: { sendMessage: jest.Mock };
  let logger: {
    setContext: jest.Mock;
    info: jest.Mock;
    warn: jest.Mock;
    error: jest.Mock;
  };

  const baseInvoice = {
    id: 'inv-100',
    billingMonth: '2026-12',
    totalAmount: new Prisma.Decimal('4850000.00'),
    dueDate: new Date('2026-12-25T00:00:00.000Z'),
    status: InvoiceStatus.PENDING,
    room: {
      code: 'P101',
      building: { name: 'Building A' },
    },
    contract: {
      tenant: {
        fullName: 'Nguyen Van A',
        telegramChatId: '987654321',
      },
    },
  };

  beforeEach(() => {
    prisma = {
      invoice: {
        findUnique: jest.fn(),
        updateMany: jest.fn(),
        findMany: jest.fn(),
      },
      notificationLog: {
        create: jest.fn().mockResolvedValue({ id: 'log-1' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    configService = {
      get: jest.fn((key: string, defaultValue?: unknown) => {
        if (key === 'REMINDER_DAYS_BEFORE_DUE') return 3;
        return defaultValue;
      }),
    };
    notificationsService = {
      enqueueInvoiceNotifications: jest
        .fn()
        .mockImplementation(async ({ tenantTelegramChatId }) => ({
          enqueuedChannels: tenantTelegramChatId
            ? [NotificationChannel.TELEGRAM]
            : [],
          jobIds: tenantTelegramChatId ? ['t1'] : [],
        })),
    };
    telegramProvider = {
      sendMessage: jest.fn().mockResolvedValue(undefined),
    };
    logger = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };

    processor = new NotificationsProcessor(
      prisma as unknown as PrismaService,
      configService as unknown as ConfigService,
      notificationsService as unknown as NotificationsService,
      telegramProvider as unknown as TelegramProvider,
      logger as unknown as PinoLogger,
    );
  });

  function makeSendJob(
    id: string,
    data: SendNotificationJobData,
    attemptsMade = 0,
  ): Job<NotificationJobData> {
    return {
      id,
      name: SEND_NOTIFICATION_JOB_NAME,
      data,
      attemptsMade,
    } as unknown as Job<NotificationJobData>;
  }

  it('sends TELEGRAM successfully, persists SENT notification log, and emits Pino JSON log', async () => {
    prisma.invoice.findUnique.mockResolvedValue(baseInvoice);

    await processor.process(
      makeSendJob('job-tg-1', {
        invoiceId: baseInvoice.id,
        channel: NotificationChannel.TELEGRAM,
        reason: 'OVERDUE',
      }),
    );

    expect(telegramProvider.sendMessage).toHaveBeenCalledWith(
      '987654321',
      expect.stringContaining('Payment Overdue'),
    );
    const sentBody = telegramProvider.sendMessage.mock.calls[0][1] as string;
    expect(sentBody).not.toContain('Please arrange payment before the due date');
    expect(sentBody).toContain('past its due date');
    expect(prisma.notificationLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        invoiceId: baseInvoice.id,
        channel: NotificationChannel.TELEGRAM,
        recipient: '987654321',
        status: NotificationStatus.SENT,
        errorMessage: null,
        sentAt: expect.any(Date),
      }),
    });
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        logType: 'notification_job',
        jobId: 'job-tg-1',
        invoiceId: baseInvoice.id,
        channel: NotificationChannel.TELEGRAM,
        status: NotificationStatus.SENT,
        attempt: 1,
        reason: 'OVERDUE',
      }),
      'notification_sent',
    );
  });

  it('records FAILED with errorMessage, emits JSON error log, and rethrows so BullMQ retries', async () => {
    prisma.invoice.findUnique.mockResolvedValue(baseInvoice);
    telegramProvider.sendMessage.mockRejectedValueOnce(
      new Error('Telegram API error (HTTP 502)'),
    );

    await expect(
      processor.process(
        makeSendJob(
          'job-fail-1',
          {
            invoiceId: baseInvoice.id,
            channel: NotificationChannel.TELEGRAM,
            reason: 'DUE_SOON',
          },
          1,
        ),
      ),
    ).rejects.toThrow('Telegram API error (HTTP 502)');

    expect(prisma.notificationLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        invoiceId: baseInvoice.id,
        channel: NotificationChannel.TELEGRAM,
        recipient: '987654321',
        status: NotificationStatus.FAILED,
        errorMessage: 'Telegram API error (HTTP 502)',
        sentAt: expect.any(Date),
      }),
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        logType: 'notification_job',
        jobId: 'job-fail-1',
        invoiceId: baseInvoice.id,
        channel: NotificationChannel.TELEGRAM,
        status: NotificationStatus.FAILED,
        attempt: 2,
        reason: 'DUE_SOON',
        errorMessage: 'Telegram API error (HTTP 502)',
      }),
      'notification_send_failed',
    );
  });

  it('skips PAID and CANCELLED invoices safely without sending or logging failure', async () => {
    prisma.invoice.findUnique
      .mockResolvedValueOnce({ ...baseInvoice, status: InvoiceStatus.PAID })
      .mockResolvedValueOnce({
        ...baseInvoice,
        status: InvoiceStatus.CANCELLED,
      });

    await processor.process(
      makeSendJob('job-paid', {
        invoiceId: baseInvoice.id,
        channel: NotificationChannel.TELEGRAM,
        reason: 'DUE_SOON',
      }),
    );
    await processor.process(
      makeSendJob('job-cancelled', {
        invoiceId: baseInvoice.id,
        channel: NotificationChannel.TELEGRAM,
        reason: 'OVERDUE',
      }),
    );

    expect(telegramProvider.sendMessage).not.toHaveBeenCalled();
    expect(prisma.notificationLog.create).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-paid',
        status: 'SKIPPED',
        invoiceStatus: InvoiceStatus.PAID,
      }),
      'notification_skipped',
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-cancelled',
        status: 'SKIPPED',
        invoiceStatus: InvoiceStatus.CANCELLED,
      }),
      'notification_skipped',
    );
  });

  it('skips TELEGRAM gracefully when tenant does not have telegramChatId', async () => {
    prisma.invoice.findUnique.mockResolvedValue({
      ...baseInvoice,
      contract: {
        tenant: {
          ...baseInvoice.contract.tenant,
          telegramChatId: null,
        },
      },
    });

    await processor.process(
      makeSendJob('job-no-tg', {
        invoiceId: baseInvoice.id,
        channel: NotificationChannel.TELEGRAM,
        reason: 'INVOICE_CREATED',
      }),
    );

    expect(telegramProvider.sendMessage).not.toHaveBeenCalled();
    expect(prisma.notificationLog.create).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-no-tg',
        channel: NotificationChannel.TELEGRAM,
        status: 'SKIPPED',
        skipReason: 'missing_telegram_chat_id',
      }),
      'notification_skipped',
    );
  });

  it('skips unsupported channels safely', async () => {
    await processor.process(
      makeSendJob('job-unsupported', {
        invoiceId: baseInvoice.id,
        channel: NotificationChannel.EMAIL,
        reason: 'INVOICE_CREATED',
      }),
    );

    expect(prisma.invoice.findUnique).not.toHaveBeenCalled();
    expect(telegramProvider.sendMessage).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-unsupported',
        status: 'SKIPPED',
        skipReason: 'unsupported_channel',
      }),
      'notification_skipped',
    );
  });

  it('throws UnrecoverableError without retrying when TELEGRAM_BOT_TOKEN is missing', async () => {
    prisma.invoice.findUnique.mockResolvedValue(baseInvoice);
    telegramProvider.sendMessage.mockRejectedValueOnce(
      new TelegramConfigError('TELEGRAM_BOT_TOKEN is not configured'),
    );

    await expect(
      processor.process(
        makeSendJob('job-no-token', {
          invoiceId: baseInvoice.id,
          channel: NotificationChannel.TELEGRAM,
          reason: 'DUE_SOON',
        }),
      ),
    ).rejects.toThrow(UnrecoverableError);

    expect(prisma.notificationLog.create).toHaveBeenCalledTimes(1);
    expect(prisma.notificationLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        invoiceId: baseInvoice.id,
        status: NotificationStatus.FAILED,
        errorMessage: 'TELEGRAM_BOT_TOKEN is not configured',
      }),
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-no-token',
        status: NotificationStatus.FAILED,
        retryable: false,
      }),
      'notification_send_failed',
    );
  });

  it('uses pre-due wording for DUE_SOON notifications', async () => {
    prisma.invoice.findUnique.mockResolvedValue(baseInvoice);

    await processor.process(
      makeSendJob('job-due-soon', {
        invoiceId: baseInvoice.id,
        channel: NotificationChannel.TELEGRAM,
        reason: 'DUE_SOON',
      }),
    );

    const sentBody = telegramProvider.sendMessage.mock.calls[0][1] as string;
    expect(sentBody).toContain('Payment Due Soon');
    expect(sentBody).toContain('Please arrange payment before the due date');
  });

  it('marks past-due PENDING invoices as OVERDUE, skips recently notified invoices, and enqueues eligible reminders', async () => {
    prisma.invoice.updateMany.mockResolvedValue({ count: 2 });
    prisma.invoice.findMany.mockResolvedValue([
      {
        id: 'inv-due-soon',
        billingMonth: '2026-12',
        status: InvoiceStatus.PENDING,
        contract: { tenant: { telegramChatId: '111222' } },
      },
      {
        id: 'inv-recently-sent',
        billingMonth: '2026-11',
        status: InvoiceStatus.OVERDUE,
        contract: { tenant: { telegramChatId: '333444' } },
      },
      {
        id: 'inv-overdue',
        billingMonth: '2026-11',
        status: InvoiceStatus.OVERDUE,
        contract: { tenant: { telegramChatId: null } },
      },
    ]);
    prisma.notificationLog.findMany.mockResolvedValueOnce([
      { invoiceId: 'inv-recently-sent' },
    ]);

    const scanJob = {
      id: 'scan-1',
      name: PAYMENT_REMINDER_SCAN_JOB_NAME,
      data: { source: 'scheduled' },
    } as unknown as Job<NotificationJobData>;

    const result = await processor.process(scanJob);

    expect(prisma.invoice.updateMany).toHaveBeenCalledWith({
      where: {
        status: InvoiceStatus.PENDING,
        dueDate: { lt: expect.any(Date) },
      },
      data: { status: InvoiceStatus.OVERDUE },
    });
    expect(prisma.notificationLog.findMany).toHaveBeenCalledWith({
      where: {
        invoiceId: { in: ['inv-due-soon', 'inv-recently-sent', 'inv-overdue'] },
        channel: NotificationChannel.TELEGRAM,
        status: NotificationStatus.SENT,
        sentAt: { gte: expect.any(Date) },
      },
      select: { invoiceId: true },
    });

    expect(notificationsService.enqueueInvoiceNotifications).toHaveBeenCalledWith(
      {
        invoiceId: 'inv-due-soon',
        billingMonth: '2026-12',
        reason: 'DUE_SOON',
        tenantTelegramChatId: '111222',
      },
    );
    expect(
      notificationsService.enqueueInvoiceNotifications,
    ).not.toHaveBeenCalledWith(
      expect.objectContaining({ invoiceId: 'inv-recently-sent' }),
    );
    expect(notificationsService.enqueueInvoiceNotifications).toHaveBeenCalledWith(
      {
        invoiceId: 'inv-overdue',
        billingMonth: '2026-11',
        reason: 'OVERDUE',
        tenantTelegramChatId: null,
      },
    );
    expect(result).toEqual(
      expect.objectContaining({
        jobId: 'scan-1',
        markedOverdueCount: 2,
        dueSoonCount: 1,
        overdueCount: 2,
        skippedRecentCount: 1,
        enqueuedJobsCount: 1,
        failedEnqueueCount: 0,
      }),
    );
  });
});

describe('NotificationsScheduler', () => {
  it('registers repeatable reminder scan job using upsertJobScheduler and REMINDER_CRON', async () => {
    const upsertJobScheduler = jest.fn().mockResolvedValue(undefined);
    const configService = {
      get: jest.fn((key: string, defaultValue?: unknown) => {
        if (key === 'REMINDER_CRON') return '0 9 * * *';
        return defaultValue;
      }),
    };
    const logger = {
      setContext: jest.fn(),
      info: jest.fn(),
    };

    const scheduler = new NotificationsScheduler(
      { upsertJobScheduler } as unknown as Queue<NotificationJobData>,
      configService as unknown as ConfigService,
      logger as unknown as PinoLogger,
    );

    await scheduler.onModuleInit();

    expect(upsertJobScheduler).toHaveBeenCalledWith(
      REMINDER_SCHEDULER_ID,
      { pattern: '0 9 * * *' },
      {
        name: PAYMENT_REMINDER_SCAN_JOB_NAME,
        data: { source: 'scheduled' },
        opts: {
          removeOnComplete: 100,
          removeOnFail: 100,
        },
      },
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        schedulerId: REMINDER_SCHEDULER_ID,
        queue: NOTIFICATIONS_QUEUE_NAME,
        cron: '0 9 * * *',
      }),
      'notification_scheduler_registered',
    );
  });
});

describe('TelegramProvider config validation', () => {
  it('throws TelegramConfigError when TELEGRAM_BOT_TOKEN is missing', async () => {
    const provider = new TelegramProvider({
      get: jest.fn(() => undefined),
    } as unknown as ConfigService);

    await expect(provider.sendMessage('12345', 'Hello')).rejects.toThrow(
      TelegramConfigError,
    );
    await expect(provider.sendMessage('12345', 'Hello')).rejects.toThrow(
      'TELEGRAM_BOT_TOKEN is not configured',
    );
  });
});
