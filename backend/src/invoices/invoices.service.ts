import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ContractStatus,
  InvoiceStatus,
  Prisma,
  RoomStatus,
  UserRole,
} from '@prisma/client';
import { SAFE_USER_SELECT } from '../auth/strategies/jwt.strategy';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { MarkPaidDto } from './dto/mark-paid.dto';
import { QueryInvoicesDto } from './dto/query-invoices.dto';

const INVOICE_SELECT = {
  id: true,
  contractId: true,
  roomId: true,
  billingMonth: true,
  rentAmount: true,
  electricAmount: true,
  waterAmount: true,
  serviceFee: true,
  totalAmount: true,
  dueDate: true,
  status: true,
  createdAt: true,
  paidAt: true,
  room: {
    select: {
      id: true,
      buildingId: true,
      code: true,
      floor: true,
      status: true,
      building: {
        select: {
          id: true,
          name: true,
        },
      },
    },
  },
  contract: {
    select: {
      id: true,
      tenantId: true,
      status: true,
      tenant: {
        select: SAFE_USER_SELECT,
      },
    },
  },
} as const;

const INVOICE_WITH_ACCESS_SELECT = {
  ...INVOICE_SELECT,
  room: {
    select: {
      id: true,
      buildingId: true,
      code: true,
      floor: true,
      status: true,
      building: {
        select: {
          id: true,
          name: true,
          ownerId: true,
          managers: {
            select: {
              managerId: true,
            },
          },
        },
      },
    },
  },
} as const;

export interface InvoiceResponse {
  id: string;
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
  createdAt: Date;
  paidAt: Date | null;
  room: {
    id: string;
    buildingId: string;
    code: string;
    floor: number;
    status: RoomStatus;
    building: {
      id: string;
      name: string;
    };
  };
  contract: {
    id: string;
    tenantId: string;
    status: ContractStatus;
    tenant: AuthenticatedUser;
  };
}

interface BuildingAccessRecord {
  id: string;
  ownerId: string;
  managers: Array<{ managerId: string }>;
}

@Injectable()
export class InvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogger: AuditLoggerService,
  ) {}

  async findAll(
    query: QueryInvoicesDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<InvoiceResponse[]> {
    const where: Prisma.InvoiceWhereInput = {};

    if (query.roomId !== undefined) {
      where.roomId = query.roomId;
    }
    if (query.contractId !== undefined) {
      where.contractId = query.contractId;
    }
    if (query.billingMonth !== undefined) {
      where.billingMonth = query.billingMonth;
    }
    if (query.status !== undefined) {
      where.status = query.status;
    }

    if (actor.role === UserRole.OWNER) {
      if (query.buildingId !== undefined) {
        await this.assertBuildingAccess(
          query.buildingId,
          actor,
          requestId,
          'invoices.list',
        );
      }
      if (query.roomId !== undefined) {
        await this.assertRoomAccess(
          query.roomId,
          actor,
          requestId,
          'invoices.list',
        );
      }
      if (query.contractId !== undefined) {
        await this.assertContractAccess(
          query.contractId,
          actor,
          requestId,
          'invoices.list',
        );
      }
      where.room = {
        ...(query.buildingId !== undefined
          ? { buildingId: query.buildingId }
          : {}),
        building: { ownerId: actor.id },
      };
    } else if (actor.role === UserRole.MANAGER) {
      if (query.buildingId !== undefined) {
        await this.assertBuildingAccess(
          query.buildingId,
          actor,
          requestId,
          'invoices.list',
        );
      }
      if (query.roomId !== undefined) {
        await this.assertRoomAccess(
          query.roomId,
          actor,
          requestId,
          'invoices.list',
        );
      }
      if (query.contractId !== undefined) {
        await this.assertContractAccess(
          query.contractId,
          actor,
          requestId,
          'invoices.list',
        );
      }
      where.room = {
        ...(query.buildingId !== undefined
          ? { buildingId: query.buildingId }
          : {}),
        building: {
          managers: {
            some: {
              managerId: actor.id,
            },
          },
        },
      };
    } else if (actor.role === UserRole.TENANT) {
      if (query.roomId !== undefined) {
        await this.assertRoomAccess(
          query.roomId,
          actor,
          requestId,
          'invoices.list',
        );
      }
      if (query.contractId !== undefined) {
        await this.assertContractAccess(
          query.contractId,
          actor,
          requestId,
          'invoices.list',
        );
      }
      where.contract = { tenantId: actor.id };
      if (query.buildingId !== undefined) {
        where.room = { buildingId: query.buildingId };
      }
    } else {
      this.auditLogger.log({
        userId: actor.id,
        action: 'invoices.list',
        resource: 'invoices',
        requestId,
        status: 'DENIED',
        metadata: { actorRole: actor.role, reason: 'insufficient_role' },
      });
      throw new ForbiddenException('Insufficient permissions to list invoices');
    }

    return this.prisma.invoice.findMany({
      where,
      select: INVOICE_SELECT,
      orderBy: [{ billingMonth: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async findOne(
    id: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<InvoiceResponse> {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id },
      select: INVOICE_WITH_ACCESS_SELECT,
    });

    if (!invoice) {
      throw new NotFoundException('Invoice not found');
    }

    const canAccess =
      this.hasBuildingAccess(invoice.room.building, actor) ||
      (actor.role === UserRole.TENANT &&
        invoice.contract.tenantId === actor.id);

    if (!canAccess) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'invoices.read',
        resource: `invoices/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          buildingId: invoice.room.buildingId,
          roomId: invoice.roomId,
          contractId: invoice.contractId,
          reason: 'invoice_access_denied',
        },
      });
      throw new ForbiddenException('You do not have access to this invoice');
    }

    return this.toInvoiceResponse(invoice);
  }

  async markPaid(
    id: string,
    dto: MarkPaidDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<InvoiceResponse> {
    if (actor.role !== UserRole.OWNER && actor.role !== UserRole.MANAGER) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'invoices.mark_paid',
        resource: `invoices/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          reason: 'manager_or_owner_required',
        },
      });
      throw new ForbiddenException(
        'Only OWNER or MANAGER can mark invoices as paid',
      );
    }

    const paidAt = dto.paidAt !== undefined ? new Date(dto.paidAt) : new Date();
    if (Number.isNaN(paidAt.getTime())) {
      throw new BadRequestException('paidAt must be a valid ISO date string');
    }

    const { updated, previousStatus } = await this.prisma.$transaction(
      async (tx) => {
        const invoice = await tx.invoice.findUnique({
          where: { id },
          select: INVOICE_WITH_ACCESS_SELECT,
        });

        if (!invoice) {
          throw new NotFoundException('Invoice not found');
        }

        if (!this.hasBuildingAccess(invoice.room.building, actor)) {
          this.auditLogger.log({
            userId: actor.id,
            action: 'invoices.mark_paid',
            resource: `invoices/${id}`,
            requestId,
            status: 'DENIED',
            metadata: {
              actorRole: actor.role,
              buildingId: invoice.room.buildingId,
              roomId: invoice.roomId,
              contractId: invoice.contractId,
              reason: 'building_access_denied',
            },
          });
          throw new ForbiddenException('You do not have access to this invoice');
        }

        if (invoice.status === InvoiceStatus.CANCELLED) {
          this.auditLogger.log({
            userId: actor.id,
            action: 'invoices.mark_paid',
            resource: `invoices/${id}`,
            requestId,
            status: 'FAILURE',
            metadata: {
              billingMonth: invoice.billingMonth,
              currentStatus: invoice.status,
              reason: 'invoice_cancelled',
            },
          });
          throw new BadRequestException(
            'Cannot mark a cancelled invoice as paid',
          );
        }

        if (invoice.status === InvoiceStatus.PAID) {
          this.auditLogger.log({
            userId: actor.id,
            action: 'invoices.mark_paid',
            resource: `invoices/${id}`,
            requestId,
            status: 'FAILURE',
            metadata: {
              billingMonth: invoice.billingMonth,
              currentStatus: invoice.status,
              reason: 'invoice_already_paid',
            },
          });
          throw new ConflictException('Invoice is already marked as paid');
        }

        const updateResult = await tx.invoice.updateMany({
          where: {
            id,
            status: {
              in: [InvoiceStatus.PENDING, InvoiceStatus.OVERDUE],
            },
          },
          data: {
            status: InvoiceStatus.PAID,
            paidAt,
          },
        });

        if (updateResult.count === 0) {
          const current = await tx.invoice.findUnique({
            where: { id },
            select: { status: true, billingMonth: true },
          });

          if (!current) {
            throw new NotFoundException('Invoice not found');
          }

          if (current.status === InvoiceStatus.CANCELLED) {
            this.auditLogger.log({
              userId: actor.id,
              action: 'invoices.mark_paid',
              resource: `invoices/${id}`,
              requestId,
              status: 'FAILURE',
              metadata: {
                billingMonth: current.billingMonth,
                currentStatus: current.status,
                reason: 'invoice_cancelled',
              },
            });
            throw new BadRequestException(
              'Cannot mark a cancelled invoice as paid',
            );
          }

          this.auditLogger.log({
            userId: actor.id,
            action: 'invoices.mark_paid',
            resource: `invoices/${id}`,
            requestId,
            status: 'FAILURE',
            metadata: {
              billingMonth: current.billingMonth,
              currentStatus: current.status,
              reason: 'invoice_already_paid',
            },
          });
          throw new ConflictException('Invoice is already marked as paid');
        }

        const nextInvoice = await tx.invoice.findUnique({
          where: { id },
          select: INVOICE_SELECT,
        });

        if (!nextInvoice) {
          throw new NotFoundException('Invoice not found');
        }

        return { updated: nextInvoice, previousStatus: invoice.status };
      },
    );

    this.auditLogger.log({
      userId: actor.id,
      action: 'invoices.mark_paid',
      resource: `invoices/${id}`,
      requestId,
      status: 'SUCCESS',
      metadata: {
        buildingId: updated.room.buildingId,
        roomId: updated.roomId,
        contractId: updated.contractId,
        billingMonth: updated.billingMonth,
        previousStatus,
        totalAmount: updated.totalAmount.toFixed(2),
        paidAt: paidAt.toISOString(),
      },
    });

    return updated;
  }

  private toInvoiceResponse(invoice: {
    id: string;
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
    createdAt: Date;
    paidAt: Date | null;
    room: {
      id: string;
      buildingId: string;
      code: string;
      floor: number;
      status: RoomStatus;
      building: {
        id: string;
        name: string;
        ownerId: string;
        managers: Array<{ managerId: string }>;
      };
    };
    contract: {
      id: string;
      tenantId: string;
      status: ContractStatus;
      tenant: AuthenticatedUser;
    };
  }): InvoiceResponse {
    return {
      id: invoice.id,
      contractId: invoice.contractId,
      roomId: invoice.roomId,
      billingMonth: invoice.billingMonth,
      rentAmount: invoice.rentAmount,
      electricAmount: invoice.electricAmount,
      waterAmount: invoice.waterAmount,
      serviceFee: invoice.serviceFee,
      totalAmount: invoice.totalAmount,
      dueDate: invoice.dueDate,
      status: invoice.status,
      createdAt: invoice.createdAt,
      paidAt: invoice.paidAt,
      room: {
        id: invoice.room.id,
        buildingId: invoice.room.buildingId,
        code: invoice.room.code,
        floor: invoice.room.floor,
        status: invoice.room.status,
        building: {
          id: invoice.room.building.id,
          name: invoice.room.building.name,
        },
      },
      contract: invoice.contract,
    };
  }

  private async assertBuildingAccess(
    buildingId: string,
    actor: AuthenticatedUser,
    requestId: string,
    action: string,
  ): Promise<void> {
    const building = await this.prisma.building.findUnique({
      where: { id: buildingId },
      select: {
        id: true,
        ownerId: true,
        managers: {
          select: {
            managerId: true,
          },
        },
      },
    });

    if (!building) {
      throw new NotFoundException('Building not found');
    }

    if (!this.hasBuildingAccess(building, actor)) {
      this.auditLogger.log({
        userId: actor.id,
        action,
        resource: `buildings/${buildingId}`,
        requestId,
        status: 'DENIED',
        metadata: { actorRole: actor.role, reason: 'building_access_denied' },
      });
      throw new ForbiddenException('You do not have access to this building');
    }
  }

  private async assertRoomAccess(
    roomId: string,
    actor: AuthenticatedUser,
    requestId: string,
    action: string,
  ): Promise<void> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: {
        id: true,
        buildingId: true,
        building: {
          select: {
            id: true,
            ownerId: true,
            managers: {
              select: {
                managerId: true,
              },
            },
          },
        },
        contracts: {
          where: { tenantId: actor.id },
          select: { id: true },
        },
      },
    });

    if (!room) {
      throw new NotFoundException('Room not found');
    }

    const canAccess =
      this.hasBuildingAccess(room.building, actor) ||
      (actor.role === UserRole.TENANT && room.contracts.length > 0);

    if (!canAccess) {
      this.auditLogger.log({
        userId: actor.id,
        action,
        resource: `rooms/${roomId}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          buildingId: room.buildingId,
          roomId,
          reason: 'room_access_denied',
        },
      });
      throw new ForbiddenException('You do not have access to this room');
    }
  }

  private async assertContractAccess(
    contractId: string,
    actor: AuthenticatedUser,
    requestId: string,
    action: string,
  ): Promise<void> {
    const contract = await this.prisma.contract.findUnique({
      where: { id: contractId },
      select: {
        id: true,
        roomId: true,
        tenantId: true,
        room: {
          select: {
            buildingId: true,
            building: {
              select: {
                id: true,
                ownerId: true,
                managers: {
                  select: {
                    managerId: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!contract) {
      throw new NotFoundException('Contract not found');
    }

    const canAccess =
      this.hasBuildingAccess(contract.room.building, actor) ||
      (actor.role === UserRole.TENANT && contract.tenantId === actor.id);

    if (!canAccess) {
      this.auditLogger.log({
        userId: actor.id,
        action,
        resource: `contracts/${contractId}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          buildingId: contract.room.buildingId,
          roomId: contract.roomId,
          contractId,
          reason: 'contract_access_denied',
        },
      });
      throw new ForbiddenException('You do not have access to this contract');
    }
  }

  private hasBuildingAccess(
    building: BuildingAccessRecord,
    actor: AuthenticatedUser,
  ): boolean {
    if (actor.role === UserRole.OWNER) {
      return building.ownerId === actor.id;
    }
    if (actor.role === UserRole.MANAGER) {
      return building.managers.some((entry) => entry.managerId === actor.id);
    }
    return false;
  }
}
