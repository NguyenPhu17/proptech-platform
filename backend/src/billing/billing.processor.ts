import { Processor, WorkerHost } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { ContractStatus, InvoiceStatus, Prisma } from '@prisma/client';
import { Job } from 'bullmq';
import { PinoLogger } from 'nestjs-pino';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  BILLING_QUEUE_NAME,
  BillingJobData,
  BillingJobResult,
  formatBillingMonth,
  formatPreviousBillingMonth,
  getBillingMonthDateRange,
} from './billing.service';

type ContractBillingOutcome =
  | { status: 'created'; invoiceId: string }
  | { status: 'skipped' }
  | { status: 'missing_meter_reading' }
  | { status: 'invalid_meter_reading' };

@Processor(BILLING_QUEUE_NAME)
export class BillingProcessor extends WorkerHost {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly notificationsService: NotificationsService,
    private readonly logger: PinoLogger,
  ) {
    super();
    this.logger.setContext(BillingProcessor.name);
  }

  async process(
    job: Job<BillingJobData, BillingJobResult>,
  ): Promise<BillingJobResult> {
    const startedAt = Date.now();
    const jobId = String(job.id ?? 'unknown');
    const billingMonth =
      job.data.billingMonth ??
      (job.data.source === 'scheduled'
        ? formatPreviousBillingMonth()
        : formatBillingMonth());
    const serviceFee =
      job.data.serviceFee ??
      this.configService.get<number>('DEFAULT_SERVICE_FEE', 0);
    const dueDays = this.configService.get<number>('INVOICE_DUE_DAYS', 7);
    const dueDate = this.calculateDueDate(dueDays);
    const normalizedServiceFee = new Prisma.Decimal(
      serviceFee,
    ).toDecimalPlaces(2);

    let createdCount = 0;
    let skippedCount = 0;
    let failedCount = 0;

    if (
      job.data.buildingId === undefined &&
      job.data.buildingIds !== undefined &&
      job.data.buildingIds.length === 0
    ) {
      return this.finalizeAndLog(
        jobId,
        billingMonth,
        job.data.source,
        createdCount,
        skippedCount,
        failedCount,
        startedAt,
      );
    }

    const { monthStart, monthEnd } = getBillingMonthDateRange(billingMonth);

    const contractWhere: Prisma.ContractWhereInput = {
      status: ContractStatus.ACTIVE,
      startDate: { lte: monthEnd },
      endDate: { gte: monthStart },
      ...(job.data.buildingId !== undefined
        ? { room: { buildingId: job.data.buildingId } }
        : job.data.buildingIds !== undefined
          ? { room: { buildingId: { in: job.data.buildingIds } } }
          : {}),
    };

    const activeContracts = await this.prisma.contract.findMany({
      where: contractWhere,
      select: {
        id: true,
        roomId: true,
        monthlyRent: true,
        tenant: {
          select: {
            telegramChatId: true,
          },
        },
        room: {
          select: {
            buildingId: true,
            building: {
              select: {
                electricityUnitPrice: true,
                waterUnitPrice: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    for (const contract of activeContracts) {
      try {
        const outcome = await this.prisma.$transaction<ContractBillingOutcome>(
          async (tx) => {
            const existing = await tx.invoice.findUnique({
              where: {
                contractId_billingMonth: {
                  contractId: contract.id,
                  billingMonth,
                },
              },
              select: { id: true },
            });

            if (existing) {
              return { status: 'skipped' };
            }

            const meterReading = await tx.meterReading.findUnique({
              where: {
                roomId_billingMonth: {
                  roomId: contract.roomId,
                  billingMonth,
                },
              },
              select: {
                electricPrev: true,
                electricCurr: true,
                waterPrev: true,
                waterCurr: true,
              },
            });

            if (!meterReading) {
              return { status: 'missing_meter_reading' };
            }

            const electricUsage = meterReading.electricCurr.minus(
              meterReading.electricPrev,
            );
            const waterUsage = meterReading.waterCurr.minus(
              meterReading.waterPrev,
            );

            if (electricUsage.isNegative() || waterUsage.isNegative()) {
              return { status: 'invalid_meter_reading' };
            }

            const electricAmount = electricUsage
              .mul(contract.room.building.electricityUnitPrice)
              .toDecimalPlaces(2);
            const waterAmount = waterUsage
              .mul(contract.room.building.waterUnitPrice)
              .toDecimalPlaces(2);
            const rentAmount = contract.monthlyRent.toDecimalPlaces(2);
            const totalAmount = rentAmount
              .plus(electricAmount)
              .plus(waterAmount)
              .plus(normalizedServiceFee)
              .toDecimalPlaces(2);

            const createdInvoice = await tx.invoice.create({
              data: {
                contractId: contract.id,
                roomId: contract.roomId,
                billingMonth,
                rentAmount,
                electricAmount,
                waterAmount,
                serviceFee: normalizedServiceFee,
                totalAmount,
                dueDate,
                status: InvoiceStatus.PENDING,
              },
              select: {
                id: true,
              },
            });

            return { status: 'created', invoiceId: createdInvoice.id };
          },
        );

        if (outcome.status === 'created') {
          createdCount += 1;
          try {
            await this.notificationsService.enqueueInvoiceNotifications({
              invoiceId: outcome.invoiceId,
              billingMonth,
              reason: 'INVOICE_CREATED',
              tenantTelegramChatId: contract.tenant.telegramChatId,
            });
          } catch (notifyError: unknown) {
            this.logger.warn(
              {
                logType: 'billing_notification_enqueue_failed',
                jobId,
                billingMonth,
                contractId: contract.id,
                invoiceId: outcome.invoiceId,
                errorMessage:
                  notifyError instanceof Error
                    ? notifyError.message
                    : String(notifyError),
              },
              'billing_notification_enqueue_failed',
            );
          }
        } else if (outcome.status === 'skipped') {
          skippedCount += 1;
        } else if (outcome.status === 'missing_meter_reading') {
          failedCount += 1;
          this.logger.warn(
            {
              logType: 'billing_contract_skipped',
              jobId,
              billingMonth,
              contractId: contract.id,
              roomId: contract.roomId,
              reason: 'missing_meter_reading',
            },
            'billing_missing_meter_reading',
          );
        } else {
          failedCount += 1;
          this.logger.warn(
            {
              logType: 'billing_contract_failed',
              jobId,
              billingMonth,
              contractId: contract.id,
              roomId: contract.roomId,
              reason: 'invalid_meter_reading',
            },
            'billing_invalid_meter_reading',
          );
        }
      } catch (error: unknown) {
        if (this.isPrismaErrorCode(error, 'P2002')) {
          skippedCount += 1;
          this.logger.info(
            {
              logType: 'billing_contract_skipped',
              jobId,
              billingMonth,
              contractId: contract.id,
              roomId: contract.roomId,
              reason: 'unique_constraint_conflict',
            },
            'billing_duplicate_invoice_skipped',
          );
        } else {
          failedCount += 1;
          this.logger.error(
            {
              logType: 'billing_contract_failed',
              jobId,
              billingMonth,
              contractId: contract.id,
              roomId: contract.roomId,
              reason: 'unexpected_error',
              errorMessage:
                error instanceof Error ? error.message : String(error),
            },
            'billing_contract_processing_failed',
          );
        }
      }
    }

    return this.finalizeAndLog(
      jobId,
      billingMonth,
      job.data.source,
      createdCount,
      skippedCount,
      failedCount,
      startedAt,
    );
  }

  private finalizeAndLog(
    jobId: string,
    billingMonth: string,
    source: BillingJobData['source'],
    createdCount: number,
    skippedCount: number,
    failedCount: number,
    startedAt: number,
  ): BillingJobResult {
    const durationMs = Date.now() - startedAt;
    const result: BillingJobResult = {
      jobId,
      billingMonth,
      createdCount,
      skippedCount,
      failedCount,
      durationMs,
    };

    this.logger.info(
      {
        logType: 'billing_job',
        jobId,
        billingMonth,
        createdCount,
        skippedCount,
        failedCount,
        durationMs,
        source,
      },
      'billing_job_completed',
    );

    return result;
  }

  private calculateDueDate(dueDays: number): Date {
    const dueDate = new Date();
    dueDate.setUTCHours(0, 0, 0, 0);
    dueDate.setUTCDate(dueDate.getUTCDate() + dueDays);
    return dueDate;
  }

  private isPrismaErrorCode(error: unknown, code: string): boolean {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      return error.code === code;
    }
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === code
    );
  }
}
