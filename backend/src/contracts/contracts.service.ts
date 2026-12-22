import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ContractStatus, Prisma, RoomStatus, UserRole } from '@prisma/client';
import { SAFE_USER_SELECT } from '../auth/strategies/jwt.strategy';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateContractDto } from './dto/create-contract.dto';
import { QueryContractsDto } from './dto/query-contracts.dto';
import { UpdateContractDto } from './dto/update-contract.dto';

const CONTRACT_SELECT = {
  id: true,
  roomId: true,
  tenantId: true,
  startDate: true,
  endDate: true,
  depositAmount: true,
  monthlyRent: true,
  status: true,
  createdAt: true,
  room: {
    select: {
      id: true,
      buildingId: true,
      code: true,
      floor: true,
      status: true,
    },
  },
  tenant: {
    select: SAFE_USER_SELECT,
  },
} as const;

const CONTRACT_WITH_ACCESS_SELECT = {
  ...CONTRACT_SELECT,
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

export interface ContractRoomSummary {
  id: string;
  buildingId: string;
  code: string;
  floor: number;
  status: RoomStatus;
}

export interface ContractResponse {
  id: string;
  roomId: string;
  tenantId: string;
  startDate: Date;
  endDate: Date;
  depositAmount: Prisma.Decimal;
  monthlyRent: Prisma.Decimal;
  status: ContractStatus;
  createdAt: Date;
  room: ContractRoomSummary;
  tenant: AuthenticatedUser;
}

export interface DeleteContractResponse {
  id: string;
  deleted: boolean;
}

interface BuildingAccessRecord {
  id: string;
  ownerId: string;
  managers: Array<{ managerId: string }>;
}

interface ContractWithAccessRecord extends ContractResponse {
  room: ContractRoomSummary & {
    building: BuildingAccessRecord;
  };
}

@Injectable()
export class ContractsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogger: AuditLoggerService,
  ) {}

  async create(
    dto: CreateContractDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<ContractResponse> {
    this.assertManagerOrOwner(
      actor,
      requestId,
      'contracts.create',
      'contracts',
    );

    const startDate = this.parseIsoDateOnly(dto.startDate, 'startDate');
    const endDate = this.parseIsoDateOnly(dto.endDate, 'endDate');

    if (endDate.getTime() <= startDate.getTime()) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'contracts.create',
        resource: `rooms/${dto.roomId}/contracts`,
        requestId,
        status: 'FAILURE',
        metadata: {
          roomId: dto.roomId,
          startDate: dto.startDate,
          endDate: dto.endDate,
          reason: 'invalid_date_range',
        },
      });
      throw new BadRequestException('endDate must be after startDate');
    }

    const room = await this.prisma.room.findUnique({
      where: { id: dto.roomId },
      select: {
        id: true,
        buildingId: true,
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
    });

    if (!room) {
      throw new NotFoundException('Room not found');
    }

    if (!this.hasBuildingAccess(room.building, actor)) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'contracts.create',
        resource: `rooms/${dto.roomId}/contracts`,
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

    const tenant = await this.prisma.user.findUnique({
      where: { id: dto.tenantId },
      select: SAFE_USER_SELECT,
    });

    if (!tenant) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'contracts.create',
        resource: `rooms/${dto.roomId}/contracts`,
        requestId,
        status: 'FAILURE',
        metadata: {
          tenantId: dto.tenantId,
          reason: 'tenant_not_found',
        },
      });
      throw new NotFoundException('Tenant user not found');
    }

    if (tenant.role !== UserRole.TENANT) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'contracts.create',
        resource: `rooms/${dto.roomId}/contracts`,
        requestId,
        status: 'FAILURE',
        metadata: {
          tenantId: dto.tenantId,
          targetRole: tenant.role,
          reason: 'invalid_tenant_role',
        },
      });
      throw new BadRequestException('Contract tenant must have TENANT role');
    }

    if (!tenant.isActive) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'contracts.create',
        resource: `rooms/${dto.roomId}/contracts`,
        requestId,
        status: 'FAILURE',
        metadata: {
          tenantId: dto.tenantId,
          reason: 'tenant_inactive',
        },
      });
      throw new BadRequestException('Tenant account is inactive');
    }

    let contract: ContractResponse;
    try {
      contract = await this.prisma.$transaction(async (tx) => {
        const currentRoom = await tx.room.findUnique({
          where: { id: dto.roomId },
          select: { id: true, status: true },
        });

        if (!currentRoom) {
          throw new NotFoundException('Room not found');
        }

        if (currentRoom.status !== RoomStatus.VACANT) {
          throw new ConflictException(
            `Room is currently ${currentRoom.status} and cannot be leased`,
          );
        }

        const existingActive = await tx.contract.findFirst({
          where: {
            roomId: dto.roomId,
            status: ContractStatus.ACTIVE,
          },
          select: { id: true },
        });

        if (existingActive) {
          throw new ConflictException('Room already has an active contract');
        }

        const roomUpdate = await tx.room.updateMany({
          where: {
            id: dto.roomId,
            status: RoomStatus.VACANT,
          },
          data: {
            status: RoomStatus.OCCUPIED,
          },
        });

        if (roomUpdate.count !== 1) {
          throw new ConflictException('Room is no longer vacant');
        }

        return tx.contract.create({
          data: {
            roomId: dto.roomId,
            tenantId: dto.tenantId,
            startDate,
            endDate,
            depositAmount: dto.depositAmount,
            monthlyRent: dto.monthlyRent,
            status: ContractStatus.ACTIVE,
          },
          select: CONTRACT_SELECT,
        });
      });
    } catch (error: unknown) {
      if (error instanceof ConflictException) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'contracts.create',
          resource: `rooms/${dto.roomId}/contracts`,
          requestId,
          status: 'FAILURE',
          metadata: {
            roomId: dto.roomId,
            tenantId: dto.tenantId,
            reason: 'room_unavailable_or_active_contract',
          },
        });
      }
      throw error;
    }

    this.auditLogger.log({
      userId: actor.id,
      action: 'contracts.create',
      resource: `contracts/${contract.id}`,
      requestId,
      status: 'SUCCESS',
      metadata: {
        buildingId: contract.room.buildingId,
        roomId: contract.roomId,
        tenantId: contract.tenantId,
        status: contract.status,
      },
    });

    return contract;
  }

  async findAll(
    query: QueryContractsDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<ContractResponse[]> {
    const where: Prisma.ContractWhereInput = {};

    if (query.roomId !== undefined) {
      where.roomId = query.roomId;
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
          'contracts.list',
        );
      }
      if (query.tenantId !== undefined) {
        where.tenantId = query.tenantId;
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
          'contracts.list',
        );
      }
      if (query.tenantId !== undefined) {
        where.tenantId = query.tenantId;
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
      if (query.tenantId !== undefined && query.tenantId !== actor.id) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'contracts.list',
          resource: 'contracts',
          requestId,
          status: 'DENIED',
          metadata: {
            actorRole: actor.role,
            requestedTenantId: query.tenantId,
            reason: 'tenant_scope_violation',
          },
        });
        throw new ForbiddenException('Tenants can only view their own contracts');
      }
      where.tenantId = actor.id;
      if (query.buildingId !== undefined) {
        where.room = { buildingId: query.buildingId };
      }
    } else {
      this.auditLogger.log({
        userId: actor.id,
        action: 'contracts.list',
        resource: 'contracts',
        requestId,
        status: 'DENIED',
        metadata: { actorRole: actor.role, reason: 'insufficient_role' },
      });
      throw new ForbiddenException(
        'Insufficient permissions to list contracts',
      );
    }

    return this.prisma.contract.findMany({
      where,
      select: CONTRACT_SELECT,
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(
    id: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<ContractResponse> {
    const contract = await this.prisma.contract.findUnique({
      where: { id },
      select: CONTRACT_WITH_ACCESS_SELECT,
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
        action: 'contracts.read',
        resource: `contracts/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          buildingId: contract.room.buildingId,
          reason: 'contract_access_denied',
        },
      });
      throw new ForbiddenException('You do not have access to this contract');
    }

    return this.stripBuildingAccess(contract);
  }

  async update(
    id: string,
    dto: UpdateContractDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<ContractResponse> {
    this.assertManagerOrOwner(
      actor,
      requestId,
      'contracts.update',
      `contracts/${id}`,
    );

    const existing = await this.findContractForManagement(
      id,
      actor,
      requestId,
      'contracts.update',
    );

    if (existing.status !== ContractStatus.ACTIVE) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'contracts.update',
        resource: `contracts/${id}`,
        requestId,
        status: 'FAILURE',
        metadata: {
          currentStatus: existing.status,
          reason: 'contract_not_active',
        },
      });
      throw new BadRequestException('Only ACTIVE contracts can be updated');
    }

    const data: Prisma.ContractUpdateInput = {};

    if (dto.endDate !== undefined) {
      const endDate = this.parseIsoDateOnly(dto.endDate, 'endDate');
      const startDateUtc = this.toUtcDateOnly(existing.startDate);
      if (endDate.getTime() <= startDateUtc.getTime()) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'contracts.update',
          resource: `contracts/${id}`,
          requestId,
          status: 'FAILURE',
          metadata: {
            endDate: dto.endDate,
            reason: 'invalid_date_range',
          },
        });
        throw new BadRequestException('endDate must be after startDate');
      }
      data.endDate = endDate;
    }

    if (dto.depositAmount !== undefined) {
      data.depositAmount = dto.depositAmount;
    }

    if (dto.monthlyRent !== undefined) {
      data.monthlyRent = dto.monthlyRent;
    }

    const updated = await this.prisma.contract.update({
      where: { id },
      data,
      select: CONTRACT_SELECT,
    });

    this.auditLogger.log({
      userId: actor.id,
      action: 'contracts.update',
      resource: `contracts/${id}`,
      requestId,
      status: 'SUCCESS',
      metadata: {
        updatedFields: Object.keys(data),
      },
    });

    return updated;
  }

  async terminate(
    id: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<ContractResponse> {
    this.assertManagerOrOwner(
      actor,
      requestId,
      'contracts.terminate',
      `contracts/${id}`,
    );

    await this.findContractForManagement(
      id,
      actor,
      requestId,
      'contracts.terminate',
    );

    let terminated: ContractResponse;
    try {
      terminated = await this.prisma.$transaction(async (tx) => {
        const currentContract = await tx.contract.findUnique({
          where: { id },
          select: { id: true, roomId: true, status: true },
        });

        if (!currentContract) {
          throw new NotFoundException('Contract not found');
        }

        if (currentContract.status !== ContractStatus.ACTIVE) {
          throw new ConflictException(
            `Contract cannot be terminated from status ${currentContract.status}`,
          );
        }

        const contractUpdate = await tx.contract.updateMany({
          where: {
            id,
            status: ContractStatus.ACTIVE,
          },
          data: {
            status: ContractStatus.TERMINATED,
          },
        });

        if (contractUpdate.count !== 1) {
          throw new ConflictException('Contract is no longer active');
        }

        await tx.room.update({
          where: { id: currentContract.roomId },
          data: { status: RoomStatus.VACANT },
        });

        return tx.contract.findUniqueOrThrow({
          where: { id },
          select: CONTRACT_SELECT,
        });
      });
    } catch (error: unknown) {
      if (error instanceof ConflictException) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'contracts.terminate',
          resource: `contracts/${id}`,
          requestId,
          status: 'FAILURE',
          metadata: {
            reason: 'contract_not_active',
          },
        });
      }
      throw error;
    }

    this.auditLogger.log({
      userId: actor.id,
      action: 'contracts.terminate',
      resource: `contracts/${id}`,
      requestId,
      status: 'SUCCESS',
      metadata: {
        buildingId: terminated.room.buildingId,
        roomId: terminated.roomId,
        tenantId: terminated.tenantId,
        status: terminated.status,
      },
    });

    return terminated;
  }

  async remove(
    id: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<DeleteContractResponse> {
    this.assertManagerOrOwner(
      actor,
      requestId,
      'contracts.delete',
      `contracts/${id}`,
    );

    const existing = await this.findContractForManagement(
      id,
      actor,
      requestId,
      'contracts.delete',
    );

    if (existing.status === ContractStatus.ACTIVE) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'contracts.delete',
        resource: `contracts/${id}`,
        requestId,
        status: 'FAILURE',
        metadata: { reason: 'contract_is_active' },
      });
      throw new ConflictException(
        'Cannot delete an ACTIVE contract; terminate it first',
      );
    }

    try {
      await this.prisma.contract.delete({
        where: { id },
      });
    } catch (error: unknown) {
      if (this.isPrismaErrorCode(error, 'P2003')) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'contracts.delete',
          resource: `contracts/${id}`,
          requestId,
          status: 'FAILURE',
          metadata: { reason: 'has_related_records' },
        });
        throw new ConflictException(
          'Cannot delete contract with existing related records',
        );
      }
      throw error;
    }

    this.auditLogger.log({
      userId: actor.id,
      action: 'contracts.delete',
      resource: `contracts/${id}`,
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

  private async findContractForManagement(
    id: string,
    actor: AuthenticatedUser,
    requestId: string,
    action: string,
  ): Promise<ContractWithAccessRecord> {
    const contract = await this.prisma.contract.findUnique({
      where: { id },
      select: CONTRACT_WITH_ACCESS_SELECT,
    });

    if (!contract) {
      throw new NotFoundException('Contract not found');
    }

    if (!this.hasBuildingAccess(contract.room.building, actor)) {
      this.auditLogger.log({
        userId: actor.id,
        action,
        resource: `contracts/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          buildingId: contract.room.buildingId,
          reason: 'building_access_denied',
        },
      });
      throw new ForbiddenException('You do not have access to this contract');
    }

    return contract;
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

  private stripBuildingAccess(
    contract: ContractWithAccessRecord,
  ): ContractResponse {
    return {
      id: contract.id,
      roomId: contract.roomId,
      tenantId: contract.tenantId,
      startDate: contract.startDate,
      endDate: contract.endDate,
      depositAmount: contract.depositAmount,
      monthlyRent: contract.monthlyRent,
      status: contract.status,
      createdAt: contract.createdAt,
      room: {
        id: contract.room.id,
        buildingId: contract.room.buildingId,
        code: contract.room.code,
        floor: contract.room.floor,
        status: contract.room.status,
      },
      tenant: contract.tenant,
    };
  }

  private parseIsoDateOnly(value: string, fieldName: string): Date {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${fieldName} must be a valid ISO date`);
    }
    return this.toUtcDateOnly(parsed);
  }

  private toUtcDateOnly(date: Date): Date {
    return new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    );
  }

  private isPrismaErrorCode(error: unknown, code: string): boolean {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === code
    );
  }
}
