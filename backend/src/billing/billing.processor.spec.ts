import { ConfigService } from '@nestjs/config';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ContractStatus, InvoiceStatus, Prisma, UserRole } from '@prisma/client';
import { Job, Queue, QueueEvents } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { BillingProcessor } from './billing.processor';
import {
  BILLING_JOB_NAME,
  BillingJobData,
  BillingJobResult,
  BillingService,
  formatPreviousBillingMonth,
  getBillingMonthDateRange,
} from './billing.service';

jest.mock('bullmq', () => {
  const actual = jest.requireActual('bullmq');
  return {
    ...actual,
    QueueEvents: jest.fn(),
  };
});

interface StoredInvoice {
  contractId: string;
  roomId: string;
  billingMonth: string;
  rentAmount: Prisma.Decimal;
  electricAmount: Prisma.Decimal;
  waterAmount: Prisma.Decimal;
  serviceFee: Prisma.Decimal;
  totalAmount: Prisma.Decimal;
  dueDate: Date;
  status: InvoiceStatus;
}

describe('BillingProcessor', () => {
  let processor: BillingProcessor;
  let storedInvoices: Map<string, StoredInvoice>;
  let meterReadings: Map<
    string,
    {
      electricPrev: Prisma.Decimal;
      electricCurr: Prisma.Decimal;
      waterPrev: Prisma.Decimal;
      waterCurr: Prisma.Decimal;
    }
  >;
  let prisma: {
    contract: { findMany: jest.Mock };
    $transaction: jest.Mock;
    invoice: { findUnique: jest.Mock; create: jest.Mock };
    meterReading: { findUnique: jest.Mock };
  };
  let configService: { get: jest.Mock };
  let notificationsService: { enqueueInvoiceNotifications: jest.Mock };
  let logger: {
    setContext: jest.Mock;
    info: jest.Mock;
    warn: jest.Mock;
    error: jest.Mock;
  };

  const contractOne = {
    id: 'contract-1',
    roomId: 'room-1',
    monthlyRent: new Prisma.Decimal('4500000.00'),
    tenant: {
      telegramChatId: '123456',
    },
    room: {
      buildingId: 'building-1',
      building: {
        electricityUnitPrice: new Prisma.Decimal('3500.50'),
        waterUnitPrice: new Prisma.Decimal('20000.25'),
      },
    },
  };

  const contractTwo = {
    id: 'contract-2',
    roomId: 'room-2',
    monthlyRent: new Prisma.Decimal('5000000.00'),
    tenant: {
      telegramChatId: null,
    },
    room: {
      buildingId: 'building-1',
      building: {
        electricityUnitPrice: new Prisma.Decimal('3500.00'),
        waterUnitPrice: new Prisma.Decimal('20000.00'),
      },
    },
  };

  beforeEach(() => {
    storedInvoices = new Map();
    meterReadings = new Map();

    const invoiceOps = {
      findUnique: jest.fn(
        async ({
          where,
        }: {
          where: {
            contractId_billingMonth: {
              contractId: string;
              billingMonth: string;
            };
          };
        }) => {
          const key = `${where.contractId_billingMonth.contractId}:${where.contractId_billingMonth.billingMonth}`;
          const existing = storedInvoices.get(key);
          return existing ? { id: key } : null;
        },
      ),
      create: jest.fn(async ({ data }: { data: StoredInvoice }) => {
        const key = `${data.contractId}:${data.billingMonth}`;
        if (storedInvoices.has(key)) {
          throw new Prisma.PrismaClientKnownRequestError(
            'Unique constraint failed on the fields: (`contract_id`,`billing_month`)',
            {
              code: 'P2002',
              clientVersion: '6.19.3',
            },
          );
        }
        storedInvoices.set(key, data);
        return { id: key, ...data };
      }),
    };

    const meterReadingOps = {
      findUnique: jest.fn(
        async ({
          where,
        }: {
          where: {
            roomId_billingMonth: { roomId: string; billingMonth: string };
          };
        }) => {
          const key = `${where.roomId_billingMonth.roomId}:${where.roomId_billingMonth.billingMonth}`;
          return meterReadings.get(key) ?? null;
        },
      ),
    };

    prisma = {
      contract: { findMany: jest.fn() },
      invoice: invoiceOps,
      meterReading: meterReadingOps,
      $transaction: jest.fn(
        async (
          fn: (tx: {
            invoice: typeof invoiceOps;
            meterReading: typeof meterReadingOps;
          }) => Promise<unknown>,
        ) => fn({ invoice: invoiceOps, meterReading: meterReadingOps }),
      ),
    };

    configService = {
      get: jest.fn((key: string, defaultValue?: unknown) => {
        if (key === 'DEFAULT_SERVICE_FEE') return 150000;
        if (key === 'INVOICE_DUE_DAYS') return 7;
        return defaultValue;
      }),
    };

    notificationsService = {
      enqueueInvoiceNotifications: jest.fn().mockResolvedValue({
        enqueuedChannels: ['TELEGRAM'],
        jobIds: ['notif-1'],
      }),
    };

    logger = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };

    processor = new BillingProcessor(
      prisma as unknown as PrismaService,
      configService as unknown as ConfigService,
      notificationsService as unknown as NotificationsService,
      logger as unknown as PinoLogger,
    );
  });

  function makeJob(
    id: string,
    data: BillingJobData,
  ): Job<BillingJobData, BillingJobResult> {
    return {
      id,
      name: BILLING_JOB_NAME,
      data,
    } as unknown as Job<BillingJobData, BillingJobResult>;
  }

  it('calculates invoice amounts accurately using Decimal arithmetic and emits required Pino JSON log fields', async () => {
    prisma.contract.findMany.mockResolvedValue([contractOne]);
    meterReadings.set('room-1:2026-12', {
      electricPrev: new Prisma.Decimal('100.20'),
      electricCurr: new Prisma.Decimal('150.40'),
      waterPrev: new Prisma.Decimal('10.00'),
      waterCurr: new Prisma.Decimal('14.00'),
    });

    const result = await processor.process(
      makeJob('job-calc-1', {
        billingMonth: '2026-12',
        serviceFee: 100000.55,
        source: 'manual',
      }),
    );

    expect(result.jobId).toBe('job-calc-1');
    expect(result.billingMonth).toBe('2026-12');
    expect(result.createdCount).toBe(1);
    expect(result.skippedCount).toBe(0);
    expect(result.failedCount).toBe(0);
    expect(typeof result.durationMs).toBe('number');
    expect(result.durationMs).toBeGreaterThanOrEqual(0);

    const created = storedInvoices.get('contract-1:2026-12');
    expect(created).toBeDefined();
    // electric: (150.40 - 100.20) * 3500.50 = 50.20 * 3500.50 = 175725.10
    // water: (14.00 - 10.00) * 20000.25 = 4.00 * 20000.25 = 80001.00
    // total: 4500000.00 + 175725.10 + 80001.00 + 100000.55 = 4855726.65
    expect(created!.rentAmount.toFixed(2)).toBe('4500000.00');
    expect(created!.electricAmount.toFixed(2)).toBe('175725.10');
    expect(created!.waterAmount.toFixed(2)).toBe('80001.00');
    expect(created!.serviceFee.toFixed(2)).toBe('100000.55');
    expect(created!.totalAmount.toFixed(2)).toBe('4855726.65');
    expect(created!.status).toBe(InvoiceStatus.PENDING);

    expect(prisma.contract.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: ContractStatus.ACTIVE,
          startDate: { lte: new Date('2026-12-31T00:00:00.000Z') },
          endDate: { gte: new Date('2026-12-01T00:00:00.000Z') },
        },
      }),
    );

    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        logType: 'billing_job',
        jobId: 'job-calc-1',
        billingMonth: '2026-12',
        createdCount: 1,
        skippedCount: 0,
        failedCount: 0,
        durationMs: expect.any(Number),
      }),
      'billing_job_completed',
    );
    expect(
      notificationsService.enqueueInvoiceNotifications,
    ).toHaveBeenCalledTimes(1);
    expect(
      notificationsService.enqueueInvoiceNotifications,
    ).toHaveBeenCalledWith({
      invoiceId: 'contract-1:2026-12',
      billingMonth: '2026-12',
      reason: 'INVOICE_CREATED',
      tenantTelegramChatId: '123456',
    });
  });

  it('is strictly idempotent across two consecutive runs for the same billingMonth', async () => {
    prisma.contract.findMany.mockResolvedValue([contractOne, contractTwo]);
    meterReadings.set('room-1:2026-12', {
      electricPrev: new Prisma.Decimal('100'),
      electricCurr: new Prisma.Decimal('150'),
      waterPrev: new Prisma.Decimal('10'),
      waterCurr: new Prisma.Decimal('14'),
    });
    meterReadings.set('room-2:2026-12', {
      electricPrev: new Prisma.Decimal('200'),
      electricCurr: new Prisma.Decimal('230'),
      waterPrev: new Prisma.Decimal('5'),
      waterCurr: new Prisma.Decimal('8'),
    });

    const firstRun = await processor.process(
      makeJob('job-run-1', {
        billingMonth: '2026-12',
        source: 'manual',
      }),
    );
    const secondRun = await processor.process(
      makeJob('job-run-2', {
        billingMonth: '2026-12',
        source: 'manual',
      }),
    );

    expect(firstRun.createdCount).toBe(2);
    expect(firstRun.skippedCount).toBe(0);
    expect(firstRun.failedCount).toBe(0);

    expect(secondRun.createdCount).toBe(0);
    expect(secondRun.skippedCount).toBe(2);
    expect(secondRun.failedCount).toBe(0);
    expect(storedInvoices.size).toBe(2);
    expect(
      notificationsService.enqueueInvoiceNotifications,
    ).toHaveBeenCalledTimes(2);

    expect(logger.info).toHaveBeenLastCalledWith(
      expect.objectContaining({
        jobId: 'job-run-2',
        billingMonth: '2026-12',
        createdCount: 0,
        skippedCount: 2,
        failedCount: 0,
        durationMs: expect.any(Number),
      }),
      'billing_job_completed',
    );
  });

  it('catches P2002 unique constraint conflicts during concurrent inserts and skips safely', async () => {
    prisma.contract.findMany.mockResolvedValue([contractOne]);
    meterReadings.set('room-1:2026-12', {
      electricPrev: new Prisma.Decimal('100'),
      electricCurr: new Prisma.Decimal('120'),
      waterPrev: new Prisma.Decimal('10'),
      waterCurr: new Prisma.Decimal('12'),
    });

    prisma.invoice.findUnique.mockResolvedValueOnce(null);
    prisma.invoice.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: '6.19.3',
      }),
    );

    const result = await processor.process(
      makeJob('job-race-1', {
        billingMonth: '2026-12',
        source: 'scheduled',
      }),
    );

    expect(result.createdCount).toBe(0);
    expect(result.skippedCount).toBe(1);
    expect(result.failedCount).toBe(0);
    expect(
      notificationsService.enqueueInvoiceNotifications,
    ).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-race-1',
        billingMonth: '2026-12',
        contractId: 'contract-1',
        reason: 'unique_constraint_conflict',
      }),
      'billing_duplicate_invoice_skipped',
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-race-1',
        billingMonth: '2026-12',
        createdCount: 0,
        skippedCount: 1,
        failedCount: 0,
        durationMs: expect.any(Number),
      }),
      'billing_job_completed',
    );
  });

  it('handles missing meter readings without crashing the batch', async () => {
    prisma.contract.findMany.mockResolvedValue([contractOne, contractTwo]);
    meterReadings.set('room-2:2026-12', {
      electricPrev: new Prisma.Decimal('10'),
      electricCurr: new Prisma.Decimal('20'),
      waterPrev: new Prisma.Decimal('1'),
      waterCurr: new Prisma.Decimal('3'),
    });

    const result = await processor.process(
      makeJob('job-missing-1', {
        billingMonth: '2026-12',
        source: 'manual',
      }),
    );

    expect(result.createdCount).toBe(1);
    expect(result.skippedCount).toBe(0);
    expect(result.failedCount).toBe(1);
    expect(
      notificationsService.enqueueInvoiceNotifications,
    ).toHaveBeenCalledTimes(1);
    expect(
      notificationsService.enqueueInvoiceNotifications,
    ).toHaveBeenCalledWith({
      invoiceId: 'contract-2:2026-12',
      billingMonth: '2026-12',
      reason: 'INVOICE_CREATED',
      tenantTelegramChatId: null,
    });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-missing-1',
        billingMonth: '2026-12',
        contractId: 'contract-1',
        roomId: 'room-1',
        reason: 'missing_meter_reading',
      }),
      'billing_missing_meter_reading',
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job-missing-1',
        billingMonth: '2026-12',
        createdCount: 1,
        skippedCount: 0,
        failedCount: 1,
        durationMs: expect.any(Number),
      }),
      'billing_job_completed',
    );
  });

  it('keeps createdCount intact and logs warning when notification enqueue fails', async () => {
    prisma.contract.findMany.mockResolvedValue([contractOne]);
    meterReadings.set('room-1:2026-12', {
      electricPrev: new Prisma.Decimal('10'),
      electricCurr: new Prisma.Decimal('20'),
      waterPrev: new Prisma.Decimal('1'),
      waterCurr: new Prisma.Decimal('2'),
    });
    notificationsService.enqueueInvoiceNotifications.mockRejectedValueOnce(
      new Error('Redis queue unavailable'),
    );

    const result = await processor.process(
      makeJob('job-notify-err', {
        billingMonth: '2026-12',
        source: 'manual',
      }),
    );

    expect(result.createdCount).toBe(1);
    expect(result.skippedCount).toBe(0);
    expect(result.failedCount).toBe(0);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        logType: 'billing_notification_enqueue_failed',
        jobId: 'job-notify-err',
        invoiceId: 'contract-1:2026-12',
        errorMessage: 'Redis queue unavailable',
      }),
      'billing_notification_enqueue_failed',
    );
  });

  it('short-circuits with zero counts when buildingIds scope is empty', async () => {
    const result = await processor.process(
      makeJob('job-empty-scope', {
        billingMonth: '2026-12',
        buildingIds: [],
        source: 'manual',
      }),
    );

    expect(prisma.contract.findMany).not.toHaveBeenCalled();
    expect(result.createdCount).toBe(0);
    expect(result.skippedCount).toBe(0);
    expect(result.failedCount).toBe(0);
  });

  it('defaults scheduled jobs without billingMonth to the previous month and filters overlapping contracts', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-05-01T02:00:00.000Z'));
      prisma.contract.findMany.mockResolvedValue([]);

      const result = await processor.process(
        makeJob('job-scheduled-may', {
          source: 'scheduled',
        }),
      );

      expect(result.billingMonth).toBe('2026-04');
      expect(prisma.contract.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: ContractStatus.ACTIVE,
            startDate: { lte: new Date('2026-04-30T00:00:00.000Z') },
            endDate: { gte: new Date('2026-04-01T00:00:00.000Z') },
          },
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('computes previous billing month across year boundaries and leap-year date ranges accurately', () => {
    expect(
      formatPreviousBillingMonth(new Date('2026-01-01T02:00:00.000Z')),
    ).toBe('2025-12');
    expect(
      formatPreviousBillingMonth(new Date('2026-03-31T23:59:59.000Z')),
    ).toBe('2026-02');
    expect(getBillingMonthDateRange('2024-02')).toEqual({
      monthStart: new Date('2024-02-01T00:00:00.000Z'),
      monthEnd: new Date('2024-02-29T00:00:00.000Z'),
    });
  });
});

describe('BillingService RBAC scoping and QueueEvents safety', () => {
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  const buildingId = '11111111-1111-4111-8111-111111111111';

  const ownerActor: AuthenticatedUser = {
    id: 'owner-1',
    email: 'owner@example.com',
    fullName: 'Owner',
    phone: null,
    telegramChatId: null,
    role: UserRole.OWNER,
    isActive: true,
    createdAt,
  };

  const unassignedManager: AuthenticatedUser = {
    id: 'manager-2',
    email: 'manager2@example.com',
    fullName: 'Manager Two',
    phone: null,
    telegramChatId: null,
    role: UserRole.MANAGER,
    isActive: true,
    createdAt,
  };

  beforeEach(() => {
    (QueueEvents as unknown as jest.Mock).mockReset();
  });

  it('throws 404 when buildingId does not exist and 403 when outside scope', async () => {
    const queue = { add: jest.fn() };
    const prisma = {
      building: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            id: buildingId,
            ownerId: ownerActor.id,
            managers: [],
          }),
        findMany: jest.fn(),
      },
    };
    const configService = { get: jest.fn(() => 0) };
    const auditLogger = { log: jest.fn() };
    const logger = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };

    const service = new BillingService(
      queue as unknown as Queue<BillingJobData, BillingJobResult>,
      prisma as unknown as PrismaService,
      configService as unknown as ConfigService,
      auditLogger as unknown as AuditLoggerService,
      logger as unknown as PinoLogger,
    );

    await expect(
      service.runBilling(
        { billingMonth: '2026-12', buildingId },
        ownerActor,
        'req-1',
      ),
    ).rejects.toThrow(NotFoundException);

    await expect(
      service.runBilling(
        { billingMonth: '2026-12', buildingId },
        unassignedManager,
        'req-2',
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(queue.add).not.toHaveBeenCalled();
  });

  it('attaches error listener, awaits waitUntilReady before waitUntilFinished, and closes on destroy', async () => {
    const events: Record<string, (err: unknown) => void> = {};
    const callOrder: string[] = [];

    const mockQueueEventsInstance: {
      on: jest.Mock;
      waitUntilReady: jest.Mock;
      close: jest.Mock;
    } = {
      on: jest.fn((event: string, handler: (err: unknown) => void) => {
        events[event] = handler;
        return mockQueueEventsInstance;
      }),
      waitUntilReady: jest.fn(async () => {
        callOrder.push('waitUntilReady');
      }),
      close: jest.fn(async () => {
        callOrder.push('close');
      }),
    };
    (QueueEvents as unknown as jest.Mock).mockImplementation(
      () => mockQueueEventsInstance,
    );

    const mockJob = {
      id: 'job-1',
      waitUntilFinished: jest.fn(async () => {
        callOrder.push('waitUntilFinished');
        return {
          jobId: 'job-1',
          billingMonth: '2026-04',
          createdCount: 2,
          skippedCount: 0,
          failedCount: 0,
          durationMs: 12,
        };
      }),
    };

    const queue = { add: jest.fn().mockResolvedValue(mockJob) };
    const prisma = {
      building: {
        findUnique: jest.fn().mockResolvedValue({
          id: buildingId,
          ownerId: ownerActor.id,
          managers: [],
        }),
        findMany: jest.fn(),
      },
    };
    const configService = {
      get: jest.fn((key: string, defaultValue?: unknown) => defaultValue),
    };
    const auditLogger = { log: jest.fn() };
    const logger = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };

    const service = new BillingService(
      queue as unknown as Queue<BillingJobData, BillingJobResult>,
      prisma as unknown as PrismaService,
      configService as unknown as ConfigService,
      auditLogger as unknown as AuditLoggerService,
      logger as unknown as PinoLogger,
    );

    const response = await service.runBilling(
      { billingMonth: '2026-04', buildingId },
      ownerActor,
      'req-3',
    );

    expect(response.status).toBe('COMPLETED');
    expect(mockQueueEventsInstance.on).toHaveBeenCalledWith(
      'error',
      expect.any(Function),
    );
    expect(callOrder).toEqual(['waitUntilReady', 'waitUntilFinished']);

    events.error(new Error('Redis connection lost'));
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        logType: 'billing_queue_events',
        queue: 'billing',
        errorMessage: 'Redis connection lost',
      }),
      'billing_queue_events_error',
    );

    await service.onModuleDestroy();
    expect(mockQueueEventsInstance.close).toHaveBeenCalledTimes(1);
  });

  it('closes and resets QueueEvents when waitUntilReady rejects', async () => {
    const mockQueueEventsInstance = {
      on: jest.fn().mockReturnThis(),
      waitUntilReady: jest
        .fn()
        .mockRejectedValueOnce(new Error('Redis unavailable'))
        .mockResolvedValueOnce(undefined),
      close: jest.fn().mockResolvedValue(undefined),
    };
    (QueueEvents as unknown as jest.Mock).mockImplementation(
      () => mockQueueEventsInstance,
    );

    const queue = {
      add: jest.fn().mockResolvedValue({
        id: 'job-2',
        waitUntilFinished: jest.fn().mockResolvedValue({
          jobId: 'job-2',
          billingMonth: '2026-04',
          createdCount: 0,
          skippedCount: 0,
          failedCount: 0,
          durationMs: 1,
        }),
      }),
    };
    const prisma = {
      building: {
        findUnique: jest.fn().mockResolvedValue({
          id: buildingId,
          ownerId: ownerActor.id,
          managers: [],
        }),
      },
    };
    const configService = {
      get: jest.fn((key: string, defaultValue?: unknown) => defaultValue),
    };
    const auditLogger = { log: jest.fn() };
    const logger = {
      setContext: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };

    const service = new BillingService(
      queue as unknown as Queue<BillingJobData, BillingJobResult>,
      prisma as unknown as PrismaService,
      configService as unknown as ConfigService,
      auditLogger as unknown as AuditLoggerService,
      logger as unknown as PinoLogger,
    );

    await expect(
      service.runBilling({ billingMonth: '2026-04', buildingId }, ownerActor, 'req-4'),
    ).rejects.toThrow('Redis unavailable');
    expect(mockQueueEventsInstance.close).toHaveBeenCalledTimes(1);

    const second = await service.runBilling(
      { billingMonth: '2026-04', buildingId },
      ownerActor,
      'req-5',
    );
    expect(second.status).toBe('COMPLETED');
    expect(QueueEvents).toHaveBeenCalledTimes(2);
  });
});
