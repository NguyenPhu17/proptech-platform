import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, RoomStatus, UserRole } from '@prisma/client';
import { SAFE_USER_SELECT } from '../auth/strategies/jwt.strategy';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateMeterReadingDto } from './dto/create-meter-reading.dto';
import { QueryMeterReadingsDto } from './dto/query-meter-readings.dto';

const METER_READING_SELECT = {
  id: true,
  roomId: true,
  billingMonth: true,
  electricPrev: true,
  electricCurr: true,
  waterPrev: true,
  waterCurr: true,
  recordedBy: true,
  recordedAt: true,
  room: {
    select: {
      id: true,
      buildingId: true,
      code: true,
      floor: true,
      status: true,
    },
  },
  recorder: {
    select: SAFE_USER_SELECT,
  },
} as const;

const METER_READING_WITH_ACCESS_SELECT = {
  ...METER_READING_SELECT,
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

export interface MeterReadingRoomSummary {
  id: string;
  buildingId: string;
  code: string;
  floor: number;
  status: RoomStatus;
}

export interface MeterReadingResponse {
  id: string;
  roomId: string;
  billingMonth: string;
  electricPrev: Prisma.Decimal;
  electricCurr: Prisma.Decimal;
  waterPrev: Prisma.Decimal;
  waterCurr: Prisma.Decimal;
  recordedBy: string;
  recordedAt: Date;
  room: MeterReadingRoomSummary;
  recorder: AuthenticatedUser;
}

interface BuildingAccessRecord {
  id: string;
  ownerId: string;
  managers: Array<{ managerId: string }>;
}

@Injectable()
export class MeterReadingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogger: AuditLoggerService,
  ) {}

  async create(
    dto: CreateMeterReadingDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<MeterReadingResponse> {
    this.assertManagerOrOwner(
      actor,
      requestId,
      'meter_readings.create',
      'meter-readings',
    );

    if (dto.electricCurr < dto.electricPrev) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'meter_readings.create',
        resource: `rooms/${dto.roomId}/meter-readings`,
        requestId,
        status: 'FAILURE',
        metadata: {
          roomId: dto.roomId,
          billingMonth: dto.billingMonth,
          electricPrev: dto.electricPrev,
          electricCurr: dto.electricCurr,
          reason: 'electric_curr_less_than_prev',
        },
      });
      throw new BadRequestException(
        'electricCurr must be greater than or equal to electricPrev',
      );
    }

    if (dto.waterCurr < dto.waterPrev) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'meter_readings.create',
        resource: `rooms/${dto.roomId}/meter-readings`,
        requestId,
        status: 'FAILURE',
        metadata: {
          roomId: dto.roomId,
          billingMonth: dto.billingMonth,
          waterPrev: dto.waterPrev,
          waterCurr: dto.waterCurr,
          reason: 'water_curr_less_than_prev',
        },
      });
      throw new BadRequestException(
        'waterCurr must be greater than or equal to waterPrev',
      );
    }

    const room = await this.prisma.room.findUnique({
      where: { id: dto.roomId },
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
      },
    });

    if (!room) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'meter_readings.create',
        resource: `rooms/${dto.roomId}/meter-readings`,
        requestId,
        status: 'FAILURE',
        metadata: {
          roomId: dto.roomId,
          billingMonth: dto.billingMonth,
          reason: 'room_not_found',
        },
      });
      throw new NotFoundException('Room not found');
    }

    if (!this.hasBuildingAccess(room.building, actor)) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'meter_readings.create',
        resource: `rooms/${dto.roomId}/meter-readings`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          buildingId: room.buildingId,
          roomId: dto.roomId,
          billingMonth: dto.billingMonth,
          reason: 'building_access_denied',
        },
      });
      throw new ForbiddenException('You do not have access to this room');
    }

    const duplicate = await this.prisma.meterReading.findUnique({
      where: {
        roomId_billingMonth: {
          roomId: dto.roomId,
          billingMonth: dto.billingMonth,
        },
      },
      select: { id: true },
    });

    if (duplicate) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'meter_readings.create',
        resource: `rooms/${dto.roomId}/meter-readings`,
        requestId,
        status: 'FAILURE',
        metadata: {
          buildingId: room.buildingId,
          roomId: dto.roomId,
          billingMonth: dto.billingMonth,
          reason: 'duplicate_meter_reading',
        },
      });
      throw new ConflictException(
        `Meter reading for room "${dto.roomId}" and billing month "${dto.billingMonth}" already exists`,
      );
    }

    let reading: MeterReadingResponse;
    try {
      reading = await this.prisma.meterReading.create({
        data: {
          roomId: dto.roomId,
          billingMonth: dto.billingMonth,
          electricPrev: dto.electricPrev,
          electricCurr: dto.electricCurr,
          waterPrev: dto.waterPrev,
          waterCurr: dto.waterCurr,
          recordedBy: actor.id,
        },
        select: METER_READING_SELECT,
      });
    } catch (error: unknown) {
      if (this.isPrismaErrorCode(error, 'P2002')) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'meter_readings.create',
          resource: `rooms/${dto.roomId}/meter-readings`,
          requestId,
          status: 'FAILURE',
          metadata: {
            buildingId: room.buildingId,
            roomId: dto.roomId,
            billingMonth: dto.billingMonth,
            reason: 'duplicate_meter_reading',
          },
        });
        throw new ConflictException(
          `Meter reading for room "${dto.roomId}" and billing month "${dto.billingMonth}" already exists`,
        );
      }
      throw error;
    }

    this.auditLogger.log({
      userId: actor.id,
      action: 'meter_readings.create',
      resource: `meter-readings/${reading.id}`,
      requestId,
      status: 'SUCCESS',
      metadata: {
        buildingId: reading.room.buildingId,
        roomId: reading.roomId,
        billingMonth: reading.billingMonth,
        electricPrev: dto.electricPrev,
        electricCurr: dto.electricCurr,
        waterPrev: dto.waterPrev,
        waterCurr: dto.waterCurr,
      },
    });

    return reading;
  }

  async findAll(
    query: QueryMeterReadingsDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<MeterReadingResponse[]> {
    const where: Prisma.MeterReadingWhereInput = {};

    if (query.roomId !== undefined) {
      where.roomId = query.roomId;
    }
    if (query.billingMonth !== undefined) {
      where.billingMonth = query.billingMonth;
    }

    if (actor.role === UserRole.OWNER) {
      if (query.buildingId !== undefined) {
        await this.assertBuildingAccess(
          query.buildingId,
          actor,
          requestId,
          'meter_readings.list',
        );
      }
      if (query.roomId !== undefined) {
        await this.assertRoomAccess(
          query.roomId,
          actor,
          requestId,
          'meter_readings.list',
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
          'meter_readings.list',
        );
      }
      if (query.roomId !== undefined) {
        await this.assertRoomAccess(
          query.roomId,
          actor,
          requestId,
          'meter_readings.list',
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
          'meter_readings.list',
          query.billingMonth,
        );
      }

      const tenantContracts = await this.prisma.contract.findMany({
        where: {
          tenantId: actor.id,
          ...(query.roomId !== undefined ? { roomId: query.roomId } : {}),
          ...(query.buildingId !== undefined
            ? { room: { buildingId: query.buildingId } }
            : {}),
        },
        select: {
          roomId: true,
          startDate: true,
          endDate: true,
          status: true,
        },
      });

      const requestedBillingMonth = query.billingMonth;
      const matchingContracts =
        requestedBillingMonth !== undefined
          ? tenantContracts.filter((contract) =>
              this.isBillingMonthWithinContract(
                requestedBillingMonth,
                contract,
              ),
            )
          : tenantContracts;

      if (matchingContracts.length === 0) {
        return [];
      }

      if (query.buildingId !== undefined) {
        where.room = { buildingId: query.buildingId };
      }

      where.OR = matchingContracts.map((contract) => ({
        roomId: contract.roomId,
        billingMonth:
          query.billingMonth !== undefined
            ? query.billingMonth
            : {
                gte: this.formatYearMonthUtc(contract.startDate),
                lte: this.formatYearMonthUtc(contract.endDate),
              },
      }));
    } else {
      this.auditLogger.log({
        userId: actor.id,
        action: 'meter_readings.list',
        resource: 'meter-readings',
        requestId,
        status: 'DENIED',
        metadata: { actorRole: actor.role, reason: 'insufficient_role' },
      });
      throw new ForbiddenException(
        'Insufficient permissions to list meter readings',
      );
    }

    return this.prisma.meterReading.findMany({
      where,
      select: METER_READING_SELECT,
      orderBy: [{ billingMonth: 'desc' }, { recordedAt: 'desc' }],
    });
  }

  async findOne(
    id: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<MeterReadingResponse> {
    const reading = await this.prisma.meterReading.findUnique({
      where: { id },
      select: {
        ...METER_READING_WITH_ACCESS_SELECT,
        room: {
          select: {
            ...METER_READING_WITH_ACCESS_SELECT.room.select,
            contracts: {
              where: {
                tenantId: actor.id,
              },
              select: {
                id: true,
                startDate: true,
                endDate: true,
                status: true,
              },
            },
          },
        },
      },
    });

    if (!reading) {
      throw new NotFoundException('Meter reading not found');
    }

    const canAccess =
      this.hasBuildingAccess(reading.room.building, actor) ||
      (actor.role === UserRole.TENANT &&
        reading.room.contracts.some((contract) =>
          this.isBillingMonthWithinContract(reading.billingMonth, contract),
        ));

    if (!canAccess) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'meter_readings.read',
        resource: `meter-readings/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          buildingId: reading.room.buildingId,
          roomId: reading.roomId,
          billingMonth: reading.billingMonth,
          reason: 'meter_reading_access_denied',
        },
      });
      throw new ForbiddenException(
        'You do not have access to this meter reading',
      );
    }

    return {
      id: reading.id,
      roomId: reading.roomId,
      billingMonth: reading.billingMonth,
      electricPrev: reading.electricPrev,
      electricCurr: reading.electricCurr,
      waterPrev: reading.waterPrev,
      waterCurr: reading.waterCurr,
      recordedBy: reading.recordedBy,
      recordedAt: reading.recordedAt,
      room: {
        id: reading.room.id,
        buildingId: reading.room.buildingId,
        code: reading.room.code,
        floor: reading.room.floor,
        status: reading.room.status,
      },
      recorder: reading.recorder,
    };
  }

  private assertManagerOrOwner(
    actor: AuthenticatedUser,
    requestId: string,
    action: string,
    resource: string,
  ): void {
    if (actor.role === UserRole.OWNER || actor.role === UserRole.MANAGER) {
      return;
    }

    this.auditLogger.log({
      userId: actor.id,
      action,
      resource,
      requestId,
      status: 'DENIED',
      metadata: { actorRole: actor.role, reason: 'manager_or_owner_required' },
    });
    throw new ForbiddenException(
      'Only OWNER or MANAGER can perform this action',
    );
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
    billingMonth?: string,
  ): Promise<void> {
    const monthBounds =
      billingMonth !== undefined
        ? this.getBillingMonthBounds(billingMonth)
        : undefined;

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
          where: {
            tenantId: actor.id,
            ...(monthBounds !== undefined
              ? {
                  startDate: { lte: monthBounds.monthEnd },
                  endDate: { gte: monthBounds.monthStart },
                }
              : {}),
          },
          select: {
            id: true,
            startDate: true,
            endDate: true,
            status: true,
          },
        },
      },
    });

    if (!room) {
      throw new NotFoundException('Room not found');
    }

    const hasTenantAccess =
      actor.role === UserRole.TENANT &&
      (billingMonth !== undefined
        ? room.contracts.some((contract) =>
            this.isBillingMonthWithinContract(billingMonth, contract),
          )
        : room.contracts.length > 0);

    const canAccess =
      this.hasBuildingAccess(room.building, actor) || hasTenantAccess;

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
          ...(billingMonth !== undefined ? { billingMonth } : {}),
          reason: 'room_access_denied',
        },
      });
      throw new ForbiddenException('You do not have access to this room');
    }
  }

  private getBillingMonthBounds(billingMonth: string): {
    monthStart: Date;
    monthEnd: Date;
  } {
    const [yearStr, monthStr] = billingMonth.split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    const monthStart = new Date(Date.UTC(year, month - 1, 1));
    const monthEnd = new Date(Date.UTC(year, month, 0));
    return { monthStart, monthEnd };
  }

  private isBillingMonthWithinContract(
    billingMonth: string,
    contract: { startDate: Date; endDate: Date },
  ): boolean {
    const { monthStart, monthEnd } = this.getBillingMonthBounds(billingMonth);
    const startDateUtc = this.toUtcDateOnly(contract.startDate);
    const endDateUtc = this.toUtcDateOnly(contract.endDate);
    return (
      startDateUtc.getTime() <= monthEnd.getTime() &&
      endDateUtc.getTime() >= monthStart.getTime()
    );
  }

  private formatYearMonthUtc(date: Date): string {
    const year = date.getUTCFullYear();
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
  }

  private toUtcDateOnly(date: Date): Date {
    return new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    );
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

  private isPrismaErrorCode(error: unknown, code: string): boolean {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === code
    );
  }
}
