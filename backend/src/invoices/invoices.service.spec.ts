import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  ContractStatus,
  InvoiceStatus,
  Prisma,
  RoomStatus,
  UserRole,
} from '@prisma/client';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { InvoicesService } from './invoices.service';

describe('InvoicesService', () => {
  let service: InvoicesService;
  let prisma: {
    building: { findUnique: jest.Mock };
    room: { findUnique: jest.Mock };
    contract: { findUnique: jest.Mock };
    invoice: {
      findMany: jest.Mock;
      findUnique: jest.Mock;
      updateMany: jest.Mock;
    };
    $transaction: jest.Mock;
  };
  let auditLogger: { log: jest.Mock };

  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  const dueDate = new Date('2026-12-08T00:00:00.000Z');

  const ownerActor: AuthenticatedUser = {
    id: 'owner-1',
    email: 'owner@example.com',
    fullName: 'Owner One',
    phone: null,
    telegramChatId: null,
    role: UserRole.OWNER,
    isActive: true,
    createdAt,
  };

  const otherOwnerActor: AuthenticatedUser = {
    ...ownerActor,
    id: 'owner-2',
    email: 'owner2@example.com',
  };

  const managerActor: AuthenticatedUser = {
    id: 'manager-1',
    email: 'manager@example.com',
    fullName: 'Manager One',
    phone: '0901234567',
    telegramChatId: null,
    role: UserRole.MANAGER,
    isActive: true,
    createdAt,
  };

  const unassignedManagerActor: AuthenticatedUser = {
    ...managerActor,
    id: 'manager-2',
    email: 'manager2@example.com',
  };

  const tenantActor: AuthenticatedUser = {
    id: 'tenant-1',
    email: 'tenant@example.com',
    fullName: 'Tenant One',
    phone: null,
    telegramChatId: null,
    role: UserRole.TENANT,
    isActive: true,
    createdAt,
  };

  const otherTenantActor: AuthenticatedUser = {
    ...tenantActor,
    id: 'tenant-2',
    email: 'tenant2@example.com',
  };

  const buildingId = '11111111-1111-4111-8111-111111111111';
  const roomId = '22222222-2222-4222-8222-222222222222';
  const contractId = '33333333-3333-4333-8333-333333333333';
  const invoiceId = '44444444-4444-4444-8444-444444444444';

  const ownedBuilding = {
    id: buildingId,
    name: 'Building A',
    ownerId: ownerActor.id,
    managers: [{ managerId: managerActor.id }],
  };

  const baseInvoice = {
    id: invoiceId,
    contractId,
    roomId,
    billingMonth: '2026-12',
    rentAmount: new Prisma.Decimal('4500000.00'),
    electricAmount: new Prisma.Decimal('175000.00'),
    waterAmount: new Prisma.Decimal('80000.00'),
    serviceFee: new Prisma.Decimal('100000.00'),
    totalAmount: new Prisma.Decimal('4855000.00'),
    dueDate,
    status: InvoiceStatus.PENDING,
    createdAt,
    paidAt: null,
    room: {
      id: roomId,
      buildingId,
      code: 'P101',
      floor: 1,
      status: RoomStatus.OCCUPIED,
      building: {
        id: buildingId,
        name: 'Building A',
      },
    },
    contract: {
      id: contractId,
      tenantId: tenantActor.id,
      status: ContractStatus.ACTIVE,
      tenant: tenantActor,
    },
  };

  const invoiceWithAccess = {
    ...baseInvoice,
    room: {
      ...baseInvoice.room,
      building: ownedBuilding,
    },
  };

  beforeEach(() => {
    const invoiceOps = {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    };
    prisma = {
      building: { findUnique: jest.fn() },
      room: { findUnique: jest.fn() },
      contract: { findUnique: jest.fn() },
      invoice: invoiceOps,
      $transaction: jest.fn(
        async (fn: (tx: { invoice: typeof invoiceOps }) => Promise<unknown>) =>
          fn({ invoice: invoiceOps }),
      ),
    };
    auditLogger = { log: jest.fn() };
    service = new InvoicesService(
      prisma as unknown as PrismaService,
      auditLogger as unknown as AuditLoggerService,
    );
  });

  describe('findAll', () => {
    it('scopes OWNER query to owned buildings with filters', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);
      prisma.invoice.findMany.mockResolvedValue([baseInvoice]);

      const result = await service.findAll(
        {
          buildingId,
          billingMonth: '2026-12',
          status: InvoiceStatus.PENDING,
        },
        ownerActor,
        'req-1',
      );

      expect(result).toEqual([baseInvoice]);
      expect(prisma.invoice.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            billingMonth: '2026-12',
            status: InvoiceStatus.PENDING,
            room: {
              buildingId,
              building: { ownerId: ownerActor.id },
            },
          },
        }),
      );
    });

    it('scopes MANAGER query to assigned buildings and rejects unassigned building filter', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);

      await expect(
        service.findAll({ buildingId }, unassignedManagerActor, 'req-2'),
      ).rejects.toThrow(ForbiddenException);

      prisma.invoice.findMany.mockResolvedValue([baseInvoice]);
      await service.findAll({}, managerActor, 'req-3');
      expect(prisma.invoice.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            room: {
              building: {
                managers: {
                  some: { managerId: managerActor.id },
                },
              },
            },
          },
        }),
      );
    });

    it('scopes TENANT query strictly to own contracts', async () => {
      prisma.invoice.findMany.mockResolvedValue([baseInvoice]);

      await service.findAll({ billingMonth: '2026-12' }, tenantActor, 'req-4');

      expect(prisma.invoice.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            billingMonth: '2026-12',
            contract: { tenantId: tenantActor.id },
          },
        }),
      );
    });

    it('forbids TENANT filtering by another tenant contractId', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        id: contractId,
        roomId,
        tenantId: tenantActor.id,
        room: { buildingId, building: ownedBuilding },
      });

      await expect(
        service.findAll({ contractId }, otherTenantActor, 'req-5'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('findOne', () => {
    it('throws NotFoundException when invoice does not exist', async () => {
      prisma.invoice.findUnique.mockResolvedValue(null);

      await expect(
        service.findOne(invoiceId, ownerActor, 'req-6'),
      ).rejects.toThrow(NotFoundException);
    });

    it('allows owning OWNER, assigned MANAGER, and owning TENANT', async () => {
      prisma.invoice.findUnique.mockResolvedValue(invoiceWithAccess);

      const ownerRes = await service.findOne(invoiceId, ownerActor, 'req-7');
      const managerRes = await service.findOne(
        invoiceId,
        managerActor,
        'req-8',
      );
      const tenantRes = await service.findOne(invoiceId, tenantActor, 'req-9');

      expect(ownerRes).toEqual(baseInvoice);
      expect(managerRes).toEqual(baseInvoice);
      expect(tenantRes).toEqual(baseInvoice);
      expect('managers' in ownerRes.room.building).toBe(false);
    });

    it('denies unrelated OWNER, unassigned MANAGER, and other TENANT', async () => {
      prisma.invoice.findUnique.mockResolvedValue(invoiceWithAccess);

      await expect(
        service.findOne(invoiceId, otherOwnerActor, 'req-10'),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.findOne(invoiceId, unassignedManagerActor, 'req-11'),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.findOne(invoiceId, otherTenantActor, 'req-12'),
      ).rejects.toThrow(ForbiddenException);
      expect(auditLogger.log).toHaveBeenCalledTimes(3);
    });
  });

  describe('markPaid', () => {
    it('forbids TENANT from marking an invoice as paid', async () => {
      await expect(
        service.markPaid(invoiceId, {}, tenantActor, 'req-13'),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.invoice.updateMany).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: tenantActor.id,
          action: 'invoices.mark_paid',
          status: 'DENIED',
        }),
      );
    });

    it('denies unassigned MANAGER from marking an invoice as paid', async () => {
      prisma.invoice.findUnique.mockResolvedValue(invoiceWithAccess);

      await expect(
        service.markPaid(invoiceId, {}, unassignedManagerActor, 'req-14'),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.invoice.updateMany).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when invoice is CANCELLED', async () => {
      prisma.invoice.findUnique.mockResolvedValue({
        ...invoiceWithAccess,
        status: InvoiceStatus.CANCELLED,
      });

      await expect(
        service.markPaid(invoiceId, {}, ownerActor, 'req-15'),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.invoice.updateMany).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'invoices.mark_paid',
          status: 'FAILURE',
        }),
      );
    });

    it('throws ConflictException when invoice is already PAID', async () => {
      prisma.invoice.findUnique.mockResolvedValue({
        ...invoiceWithAccess,
        status: InvoiceStatus.PAID,
        paidAt: new Date('2026-12-05T00:00:00.000Z'),
      });

      await expect(
        service.markPaid(invoiceId, {}, managerActor, 'req-16'),
      ).rejects.toThrow(ConflictException);

      expect(prisma.invoice.updateMany).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'invoices.mark_paid',
          status: 'FAILURE',
        }),
      );
    });

    it('marks PENDING invoice as PAID atomically with explicit paidAt and emits audit log after commit', async () => {
      const paidAtIso = '2026-12-05T10:30:00.000Z';
      const updatedInvoice = {
        ...baseInvoice,
        status: InvoiceStatus.PAID,
        paidAt: new Date(paidAtIso),
      };

      prisma.invoice.findUnique
        .mockResolvedValueOnce(invoiceWithAccess)
        .mockResolvedValueOnce(updatedInvoice);
      prisma.invoice.updateMany.mockResolvedValueOnce({ count: 1 });

      const result = await service.markPaid(
        invoiceId,
        { paidAt: paidAtIso },
        managerActor,
        'req-17',
      );

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(result).toEqual(updatedInvoice);
      expect(prisma.invoice.updateMany).toHaveBeenCalledWith({
        where: {
          id: invoiceId,
          status: {
            in: [InvoiceStatus.PENDING, InvoiceStatus.OVERDUE],
          },
        },
        data: {
          status: InvoiceStatus.PAID,
          paidAt: new Date(paidAtIso),
        },
      });
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: managerActor.id,
        action: 'invoices.mark_paid',
        resource: `invoices/${invoiceId}`,
        requestId: 'req-17',
        status: 'SUCCESS',
        metadata: {
          buildingId,
          roomId,
          contractId,
          billingMonth: '2026-12',
          previousStatus: InvoiceStatus.PENDING,
          totalAmount: '4855000.00',
          paidAt: paidAtIso,
        },
      });
    });

    it('marks OVERDUE invoice as PAID using current date when paidAt is omitted', async () => {
      let capturedPaidAt: Date | undefined;
      prisma.invoice.findUnique
        .mockResolvedValueOnce({
          ...invoiceWithAccess,
          status: InvoiceStatus.OVERDUE,
        })
        .mockImplementationOnce(async () => ({
          ...baseInvoice,
          status: InvoiceStatus.PAID,
          paidAt: capturedPaidAt!,
        }));
      prisma.invoice.updateMany.mockImplementationOnce(
        async ({ data }: { data: { status: InvoiceStatus; paidAt: Date } }) => {
          capturedPaidAt = data.paidAt;
          return { count: 1 };
        },
      );

      const before = Date.now();
      const result = await service.markPaid(invoiceId, {}, ownerActor, 'req-18');
      const after = Date.now();

      expect(result.status).toBe(InvoiceStatus.PAID);
      expect(result.paidAt).toBeInstanceOf(Date);
      expect(result.paidAt!.getTime()).toBeGreaterThanOrEqual(before);
      expect(result.paidAt!.getTime()).toBeLessThanOrEqual(after);
    });

    it('throws ConflictException on concurrent markPaid race without emitting SUCCESS audit log', async () => {
      prisma.invoice.findUnique
        .mockResolvedValueOnce(invoiceWithAccess)
        .mockResolvedValueOnce({
          status: InvoiceStatus.PAID,
          billingMonth: '2026-12',
        });
      prisma.invoice.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        service.markPaid(invoiceId, {}, managerActor, 'req-race-1'),
      ).rejects.toThrow(ConflictException);

      expect(auditLogger.log).toHaveBeenCalledTimes(1);
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'invoices.mark_paid',
          status: 'FAILURE',
          metadata: expect.objectContaining({
            currentStatus: InvoiceStatus.PAID,
            reason: 'invoice_already_paid',
          }),
        }),
      );
    });

    it('throws BadRequestException on concurrent cancel race without emitting SUCCESS audit log', async () => {
      prisma.invoice.findUnique
        .mockResolvedValueOnce(invoiceWithAccess)
        .mockResolvedValueOnce({
          status: InvoiceStatus.CANCELLED,
          billingMonth: '2026-12',
        });
      prisma.invoice.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(
        service.markPaid(invoiceId, {}, ownerActor, 'req-race-2'),
      ).rejects.toThrow(BadRequestException);

      expect(auditLogger.log).toHaveBeenCalledTimes(1);
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'invoices.mark_paid',
          status: 'FAILURE',
          metadata: expect.objectContaining({
            currentStatus: InvoiceStatus.CANCELLED,
            reason: 'invoice_cancelled',
          }),
        }),
      );
    });
  });
});
