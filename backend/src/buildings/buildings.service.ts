import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { SAFE_USER_SELECT } from '../auth/strategies/jwt.strategy';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { AssignManagerDto } from './dto/assign-manager.dto';
import { CreateBuildingDto } from './dto/create-building.dto';
import { UpdateBuildingDto } from './dto/update-building.dto';

const BUILDING_SELECT = {
  id: true,
  name: true,
  address: true,
  ownerId: true,
  electricityUnitPrice: true,
  waterUnitPrice: true,
  createdAt: true,
} as const;

const BUILDING_WITH_MANAGERS_SELECT = {
  ...BUILDING_SELECT,
  managers: {
    select: {
      manager: {
        select: SAFE_USER_SELECT,
      },
    },
  },
} as const;

export interface BuildingResponse {
  id: string;
  name: string;
  address: string;
  ownerId: string;
  electricityUnitPrice: Prisma.Decimal;
  waterUnitPrice: Prisma.Decimal;
  createdAt: Date;
}

export interface BuildingDetailResponse extends BuildingResponse {
  managers: AuthenticatedUser[];
}

export interface AssignManagerResponse {
  buildingId: string;
  managerId: string;
  manager: AuthenticatedUser;
}

export interface UnassignManagerResponse {
  buildingId: string;
  managerId: string;
  deleted: boolean;
}

export interface DeleteBuildingResponse {
  id: string;
  deleted: boolean;
}

@Injectable()
export class BuildingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogger: AuditLoggerService,
  ) {}

  async create(
    dto: CreateBuildingDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<BuildingResponse> {
    if (actor.role !== UserRole.OWNER) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'buildings.create',
        resource: 'buildings',
        requestId,
        status: 'DENIED',
        metadata: { actorRole: actor.role, reason: 'owner_role_required' },
      });
      throw new ForbiddenException('Only OWNER can create buildings');
    }

    const building = await this.prisma.building.create({
      data: {
        name: dto.name.trim(),
        address: dto.address.trim(),
        ownerId: actor.id,
        electricityUnitPrice: dto.electricityUnitPrice,
        waterUnitPrice: dto.waterUnitPrice,
      },
      select: BUILDING_SELECT,
    });

    this.auditLogger.log({
      userId: actor.id,
      action: 'buildings.create',
      resource: `buildings/${building.id}`,
      requestId,
      status: 'SUCCESS',
      metadata: {
        name: building.name,
        electricityUnitPrice: building.electricityUnitPrice.toString(),
        waterUnitPrice: building.waterUnitPrice.toString(),
      },
    });

    return building;
  }

  async findAll(actor: AuthenticatedUser): Promise<BuildingResponse[]> {
    if (actor.role === UserRole.OWNER) {
      return this.prisma.building.findMany({
        where: { ownerId: actor.id },
        select: BUILDING_SELECT,
        orderBy: { createdAt: 'desc' },
      });
    }

    if (actor.role === UserRole.MANAGER) {
      return this.prisma.building.findMany({
        where: {
          managers: {
            some: {
              managerId: actor.id,
            },
          },
        },
        select: BUILDING_SELECT,
        orderBy: { createdAt: 'desc' },
      });
    }

    throw new ForbiddenException('Insufficient permissions to list buildings');
  }

  async findOne(
    id: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<BuildingDetailResponse> {
    const building = await this.prisma.building.findUnique({
      where: { id },
      select: BUILDING_WITH_MANAGERS_SELECT,
    });

    if (!building) {
      throw new NotFoundException('Building not found');
    }

    this.assertBuildingReadAccess(
      building.id,
      building.ownerId,
      building.managers.map((entry) => entry.manager.id),
      actor,
      requestId,
      'buildings.read',
    );

    return {
      id: building.id,
      name: building.name,
      address: building.address,
      ownerId: building.ownerId,
      electricityUnitPrice: building.electricityUnitPrice,
      waterUnitPrice: building.waterUnitPrice,
      createdAt: building.createdAt,
      managers: building.managers.map((entry) => entry.manager),
    };
  }

  async update(
    id: string,
    dto: UpdateBuildingDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<BuildingResponse> {
    await this.assertBuildingOwner(id, actor, requestId, 'buildings.update');

    const data: Prisma.BuildingUpdateInput = {};
    if (dto.name !== undefined) {
      data.name = dto.name.trim();
    }
    if (dto.address !== undefined) {
      data.address = dto.address.trim();
    }
    if (dto.electricityUnitPrice !== undefined) {
      data.electricityUnitPrice = dto.electricityUnitPrice;
    }
    if (dto.waterUnitPrice !== undefined) {
      data.waterUnitPrice = dto.waterUnitPrice;
    }

    const updated = await this.prisma.building.update({
      where: { id },
      data,
      select: BUILDING_SELECT,
    });

    this.auditLogger.log({
      userId: actor.id,
      action: 'buildings.update',
      resource: `buildings/${id}`,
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
  ): Promise<DeleteBuildingResponse> {
    await this.assertBuildingOwner(id, actor, requestId, 'buildings.delete');

    const roomCount = await this.prisma.room.count({
      where: { buildingId: id },
    });

    if (roomCount > 0) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'buildings.delete',
        resource: `buildings/${id}`,
        requestId,
        status: 'FAILURE',
        metadata: { roomCount, reason: 'building_has_rooms' },
      });
      throw new ConflictException(
        `Cannot delete building while it still has ${roomCount} room(s); delete all rooms first`,
      );
    }

    try {
      await this.prisma.building.delete({
        where: { id },
      });
    } catch (error: unknown) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2003'
      ) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'buildings.delete',
          resource: `buildings/${id}`,
          requestId,
          status: 'FAILURE',
          metadata: { reason: 'has_related_records' },
        });
        throw new ConflictException(
          'Cannot delete building with existing related records',
        );
      }
      throw error;
    }

    this.auditLogger.log({
      userId: actor.id,
      action: 'buildings.delete',
      resource: `buildings/${id}`,
      requestId,
      status: 'SUCCESS',
    });

    return { id, deleted: true };
  }

  async assignManager(
    buildingId: string,
    dto: AssignManagerDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<AssignManagerResponse> {
    await this.assertBuildingOwner(
      buildingId,
      actor,
      requestId,
      'buildings.assign_manager',
    );

    const manager = await this.prisma.user.findUnique({
      where: { id: dto.managerId },
      select: SAFE_USER_SELECT,
    });

    if (!manager) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'buildings.assign_manager',
        resource: `buildings/${buildingId}/managers/${dto.managerId}`,
        requestId,
        status: 'FAILURE',
        metadata: { reason: 'manager_not_found' },
      });
      throw new NotFoundException('Manager user not found');
    }

    if (manager.role !== UserRole.MANAGER) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'buildings.assign_manager',
        resource: `buildings/${buildingId}/managers/${dto.managerId}`,
        requestId,
        status: 'FAILURE',
        metadata: { targetRole: manager.role, reason: 'invalid_role' },
      });
      throw new BadRequestException('Assigned user must have MANAGER role');
    }

    if (!manager.isActive) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'buildings.assign_manager',
        resource: `buildings/${buildingId}/managers/${dto.managerId}`,
        requestId,
        status: 'FAILURE',
        metadata: { reason: 'manager_inactive' },
      });
      throw new BadRequestException('Assigned manager account is inactive');
    }

    const existingAssignment = await this.prisma.buildingManager.findUnique({
      where: {
        buildingId_managerId: {
          buildingId,
          managerId: dto.managerId,
        },
      },
      select: { buildingId: true },
    });

    if (existingAssignment) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'buildings.assign_manager',
        resource: `buildings/${buildingId}/managers/${dto.managerId}`,
        requestId,
        status: 'FAILURE',
        metadata: { reason: 'already_assigned' },
      });
      throw new ConflictException(
        'Manager is already assigned to this building',
      );
    }

    try {
      await this.prisma.buildingManager.create({
        data: {
          buildingId,
          managerId: dto.managerId,
        },
      });
    } catch (error: unknown) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'buildings.assign_manager',
          resource: `buildings/${buildingId}/managers/${dto.managerId}`,
          requestId,
          status: 'FAILURE',
          metadata: { reason: 'already_assigned' },
        });
        throw new ConflictException(
          'Manager is already assigned to this building',
        );
      }
      throw error;
    }

    this.auditLogger.log({
      userId: actor.id,
      action: 'buildings.assign_manager',
      resource: `buildings/${buildingId}/managers/${dto.managerId}`,
      requestId,
      status: 'SUCCESS',
      metadata: { buildingId, managerId: dto.managerId },
    });

    return {
      buildingId,
      managerId: dto.managerId,
      manager,
    };
  }

  async unassignManager(
    buildingId: string,
    managerId: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<UnassignManagerResponse> {
    await this.assertBuildingOwner(
      buildingId,
      actor,
      requestId,
      'buildings.unassign_manager',
    );

    const existingAssignment = await this.prisma.buildingManager.findUnique({
      where: {
        buildingId_managerId: {
          buildingId,
          managerId,
        },
      },
      select: { buildingId: true },
    });

    if (!existingAssignment) {
      throw new NotFoundException('Manager assignment not found');
    }

    await this.prisma.buildingManager.delete({
      where: {
        buildingId_managerId: {
          buildingId,
          managerId,
        },
      },
    });

    this.auditLogger.log({
      userId: actor.id,
      action: 'buildings.unassign_manager',
      resource: `buildings/${buildingId}/managers/${managerId}`,
      requestId,
      status: 'SUCCESS',
      metadata: { buildingId, managerId },
    });

    return {
      buildingId,
      managerId,
      deleted: true,
    };
  }

  async listManagers(
    buildingId: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<AuthenticatedUser[]> {
    const building = await this.prisma.building.findUnique({
      where: { id: buildingId },
      select: {
        id: true,
        ownerId: true,
        managers: {
          select: {
            manager: {
              select: SAFE_USER_SELECT,
            },
          },
          orderBy: {
            manager: {
              createdAt: 'desc',
            },
          },
        },
      },
    });

    if (!building) {
      throw new NotFoundException('Building not found');
    }

    const managers = building.managers.map((entry) => entry.manager);

    this.assertBuildingReadAccess(
      building.id,
      building.ownerId,
      managers.map((manager) => manager.id),
      actor,
      requestId,
      'buildings.list_managers',
    );

    return managers;
  }

  private async assertBuildingOwner(
    buildingId: string,
    actor: AuthenticatedUser,
    requestId: string,
    action: string,
  ): Promise<void> {
    if (actor.role !== UserRole.OWNER) {
      this.auditLogger.log({
        userId: actor.id,
        action,
        resource: `buildings/${buildingId}`,
        requestId,
        status: 'DENIED',
        metadata: { actorRole: actor.role, reason: 'owner_role_required' },
      });
      throw new ForbiddenException('Only OWNER can perform this action');
    }

    const building = await this.prisma.building.findUnique({
      where: { id: buildingId },
      select: { id: true, ownerId: true },
    });

    if (!building) {
      throw new NotFoundException('Building not found');
    }

    if (building.ownerId !== actor.id) {
      this.auditLogger.log({
        userId: actor.id,
        action,
        resource: `buildings/${buildingId}`,
        requestId,
        status: 'DENIED',
        metadata: { actorRole: actor.role, reason: 'not_building_owner' },
      });
      throw new ForbiddenException('You do not own this building');
    }
  }

  private assertBuildingReadAccess(
    buildingId: string,
    ownerId: string,
    assignedManagerIds: string[],
    actor: AuthenticatedUser,
    requestId: string,
    action: string,
  ): void {
    if (actor.role === UserRole.OWNER && ownerId === actor.id) {
      return;
    }

    if (
      actor.role === UserRole.MANAGER &&
      assignedManagerIds.includes(actor.id)
    ) {
      return;
    }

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
