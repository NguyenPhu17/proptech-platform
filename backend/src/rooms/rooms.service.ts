import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ContractStatus, Prisma, RoomStatus, UserRole } from '@prisma/client';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateRoomDto } from './dto/create-room.dto';
import { QueryRoomsDto } from './dto/query-rooms.dto';
import { UpdateRoomDto } from './dto/update-room.dto';

const ROOM_SELECT = {
  id: true,
  buildingId: true,
  code: true,
  floor: true,
  areaSqm: true,
  baseRent: true,
  status: true,
} as const;

const ROOM_WITH_ACCESS_SELECT = {
  ...ROOM_SELECT,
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
} as const;

export interface RoomResponse {
  id: string;
  buildingId: string;
  code: string;
  floor: number;
  areaSqm: Prisma.Decimal;
  baseRent: Prisma.Decimal;
  status: RoomStatus;
}

export interface DeleteRoomResponse {
  id: string;
  deleted: boolean;
}

interface BuildingAccessRecord {
  id: string;
  ownerId: string;
  managers: Array<{ managerId: string }>;
}

@Injectable()
export class RoomsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogger: AuditLoggerService,
  ) {}

  async create(
    dto: CreateRoomDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<RoomResponse> {
    this.assertManagerOrOwner(actor, requestId, 'rooms.create', 'rooms');

    await this.assertBuildingAccess(
      dto.buildingId,
      actor,
      requestId,
      'rooms.create',
    );

    if (dto.status === RoomStatus.OCCUPIED) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'rooms.create',
        resource: `buildings/${dto.buildingId}/rooms`,
        requestId,
        status: 'FAILURE',
        metadata: {
          buildingId: dto.buildingId,
          requestedStatus: dto.status,
          reason: 'cannot_create_occupied_room',
        },
      });
      throw new BadRequestException(
        'Cannot create a room with status OCCUPIED; create an ACTIVE contract instead',
      );
    }

    const normalizedCode = dto.code.trim();

    const duplicate = await this.prisma.room.findUnique({
      where: {
        buildingId_code: {
          buildingId: dto.buildingId,
          code: normalizedCode,
        },
      },
      select: { id: true },
    });

    if (duplicate) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'rooms.create',
        resource: `buildings/${dto.buildingId}/rooms`,
        requestId,
        status: 'FAILURE',
        metadata: {
          buildingId: dto.buildingId,
          code: normalizedCode,
          reason: 'duplicate_room_code',
        },
      });
      throw new ConflictException(
        `Room code "${normalizedCode}" already exists in this building`,
      );
    }

    let room: RoomResponse;
    try {
      room = await this.prisma.room.create({
        data: {
          buildingId: dto.buildingId,
          code: normalizedCode,
          floor: dto.floor,
          areaSqm: dto.areaSqm,
          baseRent: dto.baseRent,
          status: dto.status ?? RoomStatus.VACANT,
        },
        select: ROOM_SELECT,
      });
    } catch (error: unknown) {
      if (this.isPrismaErrorCode(error, 'P2002')) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'rooms.create',
          resource: `buildings/${dto.buildingId}/rooms`,
          requestId,
          status: 'FAILURE',
          metadata: {
            buildingId: dto.buildingId,
            code: normalizedCode,
            reason: 'duplicate_room_code',
          },
        });
        throw new ConflictException(
          `Room code "${normalizedCode}" already exists in this building`,
        );
      }
      throw error;
    }

    this.auditLogger.log({
      userId: actor.id,
      action: 'rooms.create',
      resource: `rooms/${room.id}`,
      requestId,
      status: 'SUCCESS',
      metadata: {
        buildingId: room.buildingId,
        code: room.code,
        floor: room.floor,
        status: room.status,
      },
    });

    return room;
  }

  async findAll(
    query: QueryRoomsDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<RoomResponse[]> {
    const where: Prisma.RoomWhereInput = {};

    if (query.buildingId !== undefined) {
      where.buildingId = query.buildingId;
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
          'rooms.list',
        );
      }
      where.building = { ownerId: actor.id };
    } else if (actor.role === UserRole.MANAGER) {
      if (query.buildingId !== undefined) {
        await this.assertBuildingAccess(
          query.buildingId,
          actor,
          requestId,
          'rooms.list',
        );
      }
      where.building = {
        managers: {
          some: {
            managerId: actor.id,
          },
        },
      };
    } else if (actor.role === UserRole.TENANT) {
      where.contracts = {
        some: {
          tenantId: actor.id,
          status: ContractStatus.ACTIVE,
        },
      };
    } else {
      this.auditLogger.log({
        userId: actor.id,
        action: 'rooms.list',
        resource: 'rooms',
        requestId,
        status: 'DENIED',
        metadata: { actorRole: actor.role, reason: 'insufficient_role' },
      });
      throw new ForbiddenException('Insufficient permissions to list rooms');
    }

    return this.prisma.room.findMany({
      where,
      select: ROOM_SELECT,
      orderBy: [{ buildingId: 'asc' }, { code: 'asc' }],
    });
  }

  async findOne(
    id: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<RoomResponse> {
    const room = await this.prisma.room.findUnique({
      where: { id },
      select: {
        ...ROOM_WITH_ACCESS_SELECT,
        contracts: {
          where: {
            tenantId: actor.id,
            status: ContractStatus.ACTIVE,
          },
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
        action: 'rooms.read',
        resource: `rooms/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          buildingId: room.buildingId,
          reason: 'room_access_denied',
        },
      });
      throw new ForbiddenException('You do not have access to this room');
    }

    return {
      id: room.id,
      buildingId: room.buildingId,
      code: room.code,
      floor: room.floor,
      areaSqm: room.areaSqm,
      baseRent: room.baseRent,
      status: room.status,
    };
  }

  async update(
    id: string,
    dto: UpdateRoomDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<RoomResponse> {
    this.assertManagerOrOwner(actor, requestId, 'rooms.update', `rooms/${id}`);

    const existing = await this.findRoomForManagement(
      id,
      actor,
      requestId,
      'rooms.update',
    );

    const data: Prisma.RoomUpdateInput = {};
    let normalizedCode: string | undefined;

    if (dto.code !== undefined) {
      normalizedCode = dto.code.trim();
      if (normalizedCode !== existing.code) {
        const duplicate = await this.prisma.room.findUnique({
          where: {
            buildingId_code: {
              buildingId: existing.buildingId,
              code: normalizedCode,
            },
          },
          select: { id: true },
        });
        if (duplicate && duplicate.id !== id) {
          this.auditLogger.log({
            userId: actor.id,
            action: 'rooms.update',
            resource: `rooms/${id}`,
            requestId,
            status: 'FAILURE',
            metadata: {
              buildingId: existing.buildingId,
              code: normalizedCode,
              reason: 'duplicate_room_code',
            },
          });
          throw new ConflictException(
            `Room code "${normalizedCode}" already exists in this building`,
          );
        }
      }
      data.code = normalizedCode;
    }

    if (dto.floor !== undefined) {
      data.floor = dto.floor;
    }
    if (dto.areaSqm !== undefined) {
      data.areaSqm = dto.areaSqm;
    }
    if (dto.baseRent !== undefined) {
      data.baseRent = dto.baseRent;
    }
    if (dto.status !== undefined) {
      const activeContract = await this.prisma.contract.findFirst({
        where: {
          roomId: id,
          status: ContractStatus.ACTIVE,
        },
        select: { id: true },
      });

      if (activeContract && dto.status !== RoomStatus.OCCUPIED) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'rooms.update',
          resource: `rooms/${id}`,
          requestId,
          status: 'FAILURE',
          metadata: {
            buildingId: existing.buildingId,
            currentStatus: existing.status,
            requestedStatus: dto.status,
            activeContractId: activeContract.id,
            reason: 'room_has_active_contract',
          },
        });
        throw new ConflictException(
          'Cannot change room status while an ACTIVE contract exists; terminate the contract first',
        );
      }

      if (!activeContract && dto.status === RoomStatus.OCCUPIED) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'rooms.update',
          resource: `rooms/${id}`,
          requestId,
          status: 'FAILURE',
          metadata: {
            buildingId: existing.buildingId,
            currentStatus: existing.status,
            requestedStatus: dto.status,
            reason: 'no_active_contract_for_occupied_status',
          },
        });
        throw new ConflictException(
          'Cannot set room status to OCCUPIED without an ACTIVE contract; create a lease contract instead',
        );
      }

      data.status = dto.status;
    }

    let updated: RoomResponse;
    try {
      updated = await this.prisma.room.update({
        where: { id },
        data,
        select: ROOM_SELECT,
      });
    } catch (error: unknown) {
      if (this.isPrismaErrorCode(error, 'P2002')) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'rooms.update',
          resource: `rooms/${id}`,
          requestId,
          status: 'FAILURE',
          metadata: {
            buildingId: existing.buildingId,
            code: normalizedCode,
            reason: 'duplicate_room_code',
          },
        });
        throw new ConflictException(
          `Room code "${normalizedCode ?? existing.code}" already exists in this building`,
        );
      }
      throw error;
    }

    this.auditLogger.log({
      userId: actor.id,
      action: 'rooms.update',
      resource: `rooms/${id}`,
      requestId,
      status: 'SUCCESS',
      metadata: {
        updatedFields: Object.keys(data),
      },
    });

    return updated;
  }

  async remove(
    id: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<DeleteRoomResponse> {
    this.assertManagerOrOwner(actor, requestId, 'rooms.delete', `rooms/${id}`);

    await this.findRoomForManagement(id, actor, requestId, 'rooms.delete');

    try {
      await this.prisma.room.delete({
        where: { id },
      });
    } catch (error: unknown) {
      if (this.isPrismaErrorCode(error, 'P2003')) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'rooms.delete',
          resource: `rooms/${id}`,
          requestId,
          status: 'FAILURE',
          metadata: { reason: 'has_related_records' },
        });
        throw new ConflictException(
          'Cannot delete room with existing related records',
        );
      }
      throw error;
    }

    this.auditLogger.log({
      userId: actor.id,
      action: 'rooms.delete',
      resource: `rooms/${id}`,
      requestId,
      status: 'SUCCESS',
    });

    return { id, deleted: true };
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

  private async findRoomForManagement(
    id: string,
    actor: AuthenticatedUser,
    requestId: string,
    action: string,
  ): Promise<{ id: string; buildingId: string; code: string; status: RoomStatus }> {
    const room = await this.prisma.room.findUnique({
      where: { id },
      select: ROOM_WITH_ACCESS_SELECT,
    });

    if (!room) {
      throw new NotFoundException('Room not found');
    }

    if (!this.hasBuildingAccess(room.building, actor)) {
      this.auditLogger.log({
        userId: actor.id,
        action,
        resource: `rooms/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          buildingId: room.buildingId,
          reason: 'building_access_denied',
        },
      });
      throw new ForbiddenException('You do not have access to this room');
    }

    return {
      id: room.id,
      buildingId: room.buildingId,
      code: room.code,
      status: room.status,
    };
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
