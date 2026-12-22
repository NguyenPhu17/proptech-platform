import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ContractStatus,
  Prisma,
  RoomStatus,
  TicketPriority,
  TicketStatus,
  UserRole,
} from '@prisma/client';
import { SAFE_USER_SELECT } from '../auth/strategies/jwt.strategy';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateTicketDto } from './dto/create-ticket.dto';
import { QueryTicketsDto } from './dto/query-tickets.dto';
import { UpdateTicketStatusDto } from './dto/update-ticket-status.dto';
import {
  canActorPerformTransition,
  getTicketTransitionRule,
} from './ticket-state-machine';

const TICKET_SELECT = {
  id: true,
  roomId: true,
  createdBy: true,
  assignedTo: true,
  title: true,
  description: true,
  priority: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  room: {
    select: {
      id: true,
      buildingId: true,
      code: true,
      floor: true,
      status: true,
    },
  },
  creator: {
    select: SAFE_USER_SELECT,
  },
  assignee: {
    select: SAFE_USER_SELECT,
  },
} as const;

const TICKET_WITH_ACCESS_SELECT = {
  ...TICKET_SELECT,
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

export interface TicketRoomSummary {
  id: string;
  buildingId: string;
  code: string;
  floor: number;
  status: RoomStatus;
}

export interface TicketResponse {
  id: string;
  roomId: string;
  createdBy: string;
  assignedTo: string | null;
  title: string;
  description: string;
  priority: TicketPriority;
  status: TicketStatus;
  createdAt: Date;
  updatedAt: Date;
  room: TicketRoomSummary;
  creator: AuthenticatedUser;
  assignee: AuthenticatedUser | null;
}

interface BuildingAccessRecord {
  id: string;
  ownerId: string;
  managers: Array<{ managerId: string }>;
}

interface TicketWithAccessRecord extends TicketResponse {
  room: TicketRoomSummary & {
    building: BuildingAccessRecord;
  };
}

@Injectable()
export class TicketsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogger: AuditLoggerService,
  ) {}

  async create(
    dto: CreateTicketDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<TicketResponse> {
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
      this.auditLogger.log({
        userId: actor.id,
        action: 'tickets.create',
        resource: `rooms/${dto.roomId}/tickets`,
        requestId,
        status: 'FAILURE',
        metadata: {
          roomId: dto.roomId,
          reason: 'room_not_found',
        },
      });
      throw new NotFoundException('Room not found');
    }

    const canCreate =
      this.hasBuildingAccess(room.building, actor) ||
      (actor.role === UserRole.TENANT && room.contracts.length > 0);

    if (!canCreate) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'tickets.create',
        resource: `rooms/${dto.roomId}/tickets`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          buildingId: room.buildingId,
          roomId: dto.roomId,
          reason:
            actor.role === UserRole.TENANT
              ? 'no_active_contract_for_room'
              : 'building_access_denied',
        },
      });
      throw new ForbiddenException(
        'You do not have permission to create a ticket for this room',
      );
    }

    if (dto.assignedTo !== undefined) {
      if (!this.isStaffRole(actor.role)) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'tickets.create',
          resource: `rooms/${dto.roomId}/tickets`,
          requestId,
          status: 'DENIED',
          metadata: {
            actorRole: actor.role,
            buildingId: room.buildingId,
            roomId: dto.roomId,
            assignedTo: dto.assignedTo,
            reason: 'tenant_cannot_assign_ticket',
          },
        });
        throw new ForbiddenException(
          'Only OWNER or MANAGER can assign a ticket',
        );
      }

      await this.assertValidAssignee(
        dto.assignedTo,
        room.building,
        actor,
        requestId,
        'tickets.create',
        `rooms/${dto.roomId}/tickets`,
      );
    }

    const ticket = await this.prisma.ticket.create({
      data: {
        roomId: dto.roomId,
        createdBy: actor.id,
        assignedTo: dto.assignedTo ?? null,
        title: dto.title,
        description: dto.description,
        priority: dto.priority ?? TicketPriority.MEDIUM,
        status: TicketStatus.OPEN,
      },
      select: TICKET_SELECT,
    });

    this.auditLogger.log({
      userId: actor.id,
      action: 'tickets.create',
      resource: `tickets/${ticket.id}`,
      requestId,
      status: 'SUCCESS',
      metadata: {
        buildingId: ticket.room.buildingId,
        roomId: ticket.roomId,
        priority: ticket.priority,
        ticketStatus: ticket.status,
        assignedTo: ticket.assignedTo,
      },
    });

    return ticket;
  }

  async findAll(
    query: QueryTicketsDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<TicketResponse[]> {
    const where: Prisma.TicketWhereInput = {};

    if (query.roomId !== undefined) {
      where.roomId = query.roomId;
    }
    if (query.status !== undefined) {
      where.status = query.status;
    }
    if (query.priority !== undefined) {
      where.priority = query.priority;
    }

    if (actor.role === UserRole.OWNER) {
      if (query.buildingId !== undefined) {
        await this.assertBuildingAccess(
          query.buildingId,
          actor,
          requestId,
          'tickets.list',
        );
      }
      if (query.roomId !== undefined) {
        await this.assertRoomAccess(
          query.roomId,
          actor,
          requestId,
          'tickets.list',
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
          'tickets.list',
        );
      }
      if (query.roomId !== undefined) {
        await this.assertRoomAccess(
          query.roomId,
          actor,
          requestId,
          'tickets.list',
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
      where.createdBy = actor.id;
      if (query.buildingId !== undefined) {
        where.room = { buildingId: query.buildingId };
      }
    } else {
      this.auditLogger.log({
        userId: actor.id,
        action: 'tickets.list',
        resource: 'tickets',
        requestId,
        status: 'DENIED',
        metadata: { actorRole: actor.role, reason: 'insufficient_role' },
      });
      throw new ForbiddenException('Insufficient permissions to list tickets');
    }

    return this.prisma.ticket.findMany({
      where,
      select: TICKET_SELECT,
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(
    id: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<TicketResponse> {
    const ticket = await this.prisma.ticket.findUnique({
      where: { id },
      select: TICKET_WITH_ACCESS_SELECT,
    });

    if (!ticket) {
      throw new NotFoundException('Ticket not found');
    }

    if (!this.canAccessTicket(ticket, actor)) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'tickets.read',
        resource: `tickets/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          buildingId: ticket.room.buildingId,
          roomId: ticket.roomId,
          reason: 'ticket_access_denied',
        },
      });
      throw new ForbiddenException('You do not have access to this ticket');
    }

    return this.stripBuildingAccess(ticket);
  }

  async updateStatus(
    id: string,
    dto: UpdateTicketStatusDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<TicketResponse> {
    const ticket = await this.prisma.ticket.findUnique({
      where: { id },
      select: TICKET_WITH_ACCESS_SELECT,
    });

    if (!ticket) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'tickets.update_status',
        resource: `tickets/${id}`,
        requestId,
        status: 'FAILURE',
        metadata: {
          toStatus: dto.status,
          reason: 'ticket_not_found',
        },
      });
      throw new NotFoundException('Ticket not found');
    }

    if (!this.canAccessTicket(ticket, actor)) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'tickets.update_status',
        resource: `tickets/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          buildingId: ticket.room.buildingId,
          roomId: ticket.roomId,
          fromStatus: ticket.status,
          toStatus: dto.status,
          reason: 'ticket_access_denied',
        },
      });
      throw new ForbiddenException('You do not have access to this ticket');
    }

    const rule = getTicketTransitionRule(ticket.status, dto.status);
    if (!rule) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'tickets.update_status',
        resource: `tickets/${id}`,
        requestId,
        status: 'FAILURE',
        metadata: {
          buildingId: ticket.room.buildingId,
          roomId: ticket.roomId,
          fromStatus: ticket.status,
          toStatus: dto.status,
          reason: 'invalid_status_transition',
        },
      });
      throw new BadRequestException(
        `Invalid ticket status transition from ${ticket.status} to ${dto.status}`,
      );
    }

    if (!canActorPerformTransition(rule, actor, ticket.createdBy)) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'tickets.update_status',
        resource: `tickets/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          buildingId: ticket.room.buildingId,
          roomId: ticket.roomId,
          fromStatus: ticket.status,
          toStatus: dto.status,
          reason: 'transition_role_forbidden',
        },
      });
      throw new ForbiddenException(
        `Role ${actor.role} is not allowed to transition ticket from ${ticket.status} to ${dto.status}`,
      );
    }

    const updateData: Prisma.TicketUncheckedUpdateManyInput = {
      status: dto.status,
    };

    if (dto.assignedTo !== undefined) {
      if (!this.isStaffRole(actor.role)) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'tickets.update_status',
          resource: `tickets/${id}`,
          requestId,
          status: 'DENIED',
          metadata: {
            actorRole: actor.role,
            buildingId: ticket.room.buildingId,
            roomId: ticket.roomId,
            fromStatus: ticket.status,
            toStatus: dto.status,
            assignedTo: dto.assignedTo,
            reason: 'tenant_cannot_assign_ticket',
          },
        });
        throw new ForbiddenException(
          'Only OWNER or MANAGER can assign a ticket',
        );
      }

      await this.assertValidAssignee(
        dto.assignedTo,
        ticket.room.building,
        actor,
        requestId,
        'tickets.update_status',
        `tickets/${id}`,
      );
      updateData.assignedTo = dto.assignedTo;
    } else if (
      this.isStaffRole(actor.role) &&
      ticket.status === TicketStatus.OPEN &&
      dto.status === TicketStatus.IN_PROGRESS &&
      ticket.assignedTo === null
    ) {
      updateData.assignedTo = actor.id;
    }

    let updated: TicketResponse;
    try {
      updated = await this.prisma.$transaction(async (tx) => {
        const result = await tx.ticket.updateMany({
          where: {
            id,
            status: ticket.status,
          },
          data: updateData,
        });

        if (result.count !== 1) {
          throw new ConflictException(
            'Ticket status was changed by another request; please retry',
          );
        }

        return tx.ticket.findUniqueOrThrow({
          where: { id },
          select: TICKET_SELECT,
        });
      });
    } catch (error: unknown) {
      if (error instanceof ConflictException) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'tickets.update_status',
          resource: `tickets/${id}`,
          requestId,
          status: 'FAILURE',
          metadata: {
            buildingId: ticket.room.buildingId,
            roomId: ticket.roomId,
            fromStatus: ticket.status,
            toStatus: dto.status,
            reason: 'concurrent_status_conflict',
          },
        });
      }
      throw error;
    }

    this.auditLogger.log({
      userId: actor.id,
      action: 'tickets.update_status',
      resource: `tickets/${id}`,
      requestId,
      status: 'SUCCESS',
      metadata: {
        buildingId: updated.room.buildingId,
        roomId: updated.roomId,
        fromStatus: ticket.status,
        toStatus: updated.status,
        assignedTo: updated.assignedTo,
      },
    });

    return updated;
  }

  private async assertValidAssignee(
    assigneeId: string,
    building: BuildingAccessRecord,
    actor: AuthenticatedUser,
    requestId: string,
    action: string,
    resource: string,
  ): Promise<void> {
    const assignee = await this.prisma.user.findUnique({
      where: { id: assigneeId },
      select: SAFE_USER_SELECT,
    });

    if (!assignee) {
      this.auditLogger.log({
        userId: actor.id,
        action,
        resource,
        requestId,
        status: 'FAILURE',
        metadata: {
          buildingId: building.id,
          assignedTo: assigneeId,
          reason: 'assignee_not_found',
        },
      });
      throw new NotFoundException('Assignee user not found');
    }

    if (!assignee.isActive) {
      this.auditLogger.log({
        userId: actor.id,
        action,
        resource,
        requestId,
        status: 'FAILURE',
        metadata: {
          buildingId: building.id,
          assignedTo: assigneeId,
          reason: 'assignee_inactive',
        },
      });
      throw new BadRequestException('Assignee account is inactive');
    }

    if (!this.isStaffRole(assignee.role)) {
      this.auditLogger.log({
        userId: actor.id,
        action,
        resource,
        requestId,
        status: 'FAILURE',
        metadata: {
          buildingId: building.id,
          assignedTo: assigneeId,
          assigneeRole: assignee.role,
          reason: 'invalid_assignee_role',
        },
      });
      throw new BadRequestException(
        'Assignee must have OWNER or MANAGER role',
      );
    }

    if (!this.hasBuildingAccess(building, assignee)) {
      this.auditLogger.log({
        userId: actor.id,
        action,
        resource,
        requestId,
        status: 'FAILURE',
        metadata: {
          buildingId: building.id,
          assignedTo: assigneeId,
          assigneeRole: assignee.role,
          reason: 'assignee_no_building_access',
        },
      });
      throw new BadRequestException(
        'Assignee does not have access to this building',
      );
    }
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
      },
    });

    if (!room) {
      throw new NotFoundException('Room not found');
    }

    if (!this.hasBuildingAccess(room.building, actor)) {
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

  private canAccessTicket(
    ticket: TicketWithAccessRecord,
    actor: AuthenticatedUser,
  ): boolean {
    return (
      this.hasBuildingAccess(ticket.room.building, actor) ||
      (actor.role === UserRole.TENANT && ticket.createdBy === actor.id)
    );
  }

  private hasBuildingAccess(
    building: BuildingAccessRecord,
    user: Pick<AuthenticatedUser, 'id' | 'role'>,
  ): boolean {
    if (user.role === UserRole.OWNER) {
      return building.ownerId === user.id;
    }
    if (user.role === UserRole.MANAGER) {
      return building.managers.some((entry) => entry.managerId === user.id);
    }
    return false;
  }

  private isStaffRole(role: UserRole): boolean {
    return role === UserRole.OWNER || role === UserRole.MANAGER;
  }

  private stripBuildingAccess(ticket: TicketWithAccessRecord): TicketResponse {
    return {
      id: ticket.id,
      roomId: ticket.roomId,
      createdBy: ticket.createdBy,
      assignedTo: ticket.assignedTo,
      title: ticket.title,
      description: ticket.description,
      priority: ticket.priority,
      status: ticket.status,
      createdAt: ticket.createdAt,
      updatedAt: ticket.updatedAt,
      room: {
        id: ticket.room.id,
        buildingId: ticket.room.buildingId,
        code: ticket.room.code,
        floor: ticket.room.floor,
        status: ticket.room.status,
      },
      creator: ticket.creator,
      assignee: ticket.assignee,
    };
  }
}
