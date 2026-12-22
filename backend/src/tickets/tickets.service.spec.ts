import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  RoomStatus,
  TicketPriority,
  TicketStatus,
  UserRole,
} from '@prisma/client';
import { validate } from 'class-validator';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateTicketDto } from './dto/create-ticket.dto';
import { QueryTicketsDto } from './dto/query-tickets.dto';
import { UpdateTicketStatusDto } from './dto/update-ticket-status.dto';
import { assertTicketStatusTransition } from './ticket-state-machine';
import { TicketsService } from './tickets.service';

describe('TicketsService', () => {
  let service: TicketsService;
  let txMock: {
    ticket: {
      updateMany: jest.Mock;
      findUniqueOrThrow: jest.Mock;
    };
  };
  let prisma: {
    building: {
      findUnique: jest.Mock;
    };
    room: {
      findUnique: jest.Mock;
    };
    user: {
      findUnique: jest.Mock;
    };
    ticket: {
      create: jest.Mock;
      findMany: jest.Mock;
      findUnique: jest.Mock;
    };
    $transaction: jest.Mock;
  };
  let auditLogger: { log: jest.Mock };

  const timestamp = new Date('2026-12-22T09:00:00.000Z');
  const buildingId = '11111111-1111-4111-8111-111111111111';
  const roomId = '22222222-2222-4222-8222-222222222222';
  const ticketId = '33333333-3333-4333-8333-333333333333';
  const contractId = '44444444-4444-4444-8444-444444444444';

  const ownerActor: AuthenticatedUser = {
    id: 'owner-1',
    email: 'owner@example.com',
    fullName: 'Owner One',
    phone: null,
    telegramChatId: null,
    role: UserRole.OWNER,
    isActive: true,
    createdAt: timestamp,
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
    createdAt: timestamp,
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
    createdAt: timestamp,
  };

  const otherTenantActor: AuthenticatedUser = {
    ...tenantActor,
    id: 'tenant-2',
    email: 'tenant2@example.com',
  };

  const ownedBuilding = {
    id: buildingId,
    ownerId: ownerActor.id,
    managers: [{ managerId: managerActor.id }],
  };

  const roomSummary = {
    id: roomId,
    buildingId,
    code: 'P101',
    floor: 1,
    status: RoomStatus.OCCUPIED,
  };

  function makeTicketRecord(overrides?: {
    status?: TicketStatus;
    createdBy?: string;
    assignedTo?: string | null;
    priority?: TicketPriority;
  }) {
    const status = overrides?.status ?? TicketStatus.OPEN;
    const createdBy = overrides?.createdBy ?? tenantActor.id;
    const assignedTo =
      overrides?.assignedTo !== undefined ? overrides.assignedTo : null;
    const priority = overrides?.priority ?? TicketPriority.MEDIUM;

    return {
      id: ticketId,
      roomId,
      createdBy,
      assignedTo,
      title: 'Air conditioner leak',
      description: 'Water dripping from AC unit in bedroom',
      priority,
      status,
      createdAt: timestamp,
      updatedAt: timestamp,
      room: {
        ...roomSummary,
        building: ownedBuilding,
      },
      creator: createdBy === tenantActor.id ? tenantActor : managerActor,
      assignee: assignedTo === managerActor.id ? managerActor : null,
    };
  }

  function stripBuilding(record: ReturnType<typeof makeTicketRecord>) {
    return {
      id: record.id,
      roomId: record.roomId,
      createdBy: record.createdBy,
      assignedTo: record.assignedTo,
      title: record.title,
      description: record.description,
      priority: record.priority,
      status: record.status,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      room: roomSummary,
      creator: record.creator,
      assignee: record.assignee,
    };
  }

  beforeEach(() => {
    txMock = {
      ticket: {
        updateMany: jest.fn(),
        findUniqueOrThrow: jest.fn(),
      },
    };

    prisma = {
      building: {
        findUnique: jest.fn(),
      },
      room: {
        findUnique: jest.fn(),
      },
      user: {
        findUnique: jest.fn(),
      },
      ticket: {
        create: jest.fn(),
        findMany: jest.fn(),
        findUnique: jest.fn(),
      },
      $transaction: jest.fn((callback: (tx: typeof txMock) => unknown) =>
        callback(txMock),
      ),
    };

    auditLogger = {
      log: jest.fn(),
    };

    service = new TicketsService(
      prisma as unknown as PrismaService,
      auditLogger as unknown as AuditLoggerService,
    );
  });

  describe('ticket-state-machine helper', () => {
    it('allows all 4 valid transitions for authorized actors', () => {
      expect(() =>
        assertTicketStatusTransition(
          TicketStatus.OPEN,
          TicketStatus.IN_PROGRESS,
          managerActor,
          tenantActor.id,
        ),
      ).not.toThrow();
      expect(() =>
        assertTicketStatusTransition(
          TicketStatus.IN_PROGRESS,
          TicketStatus.RESOLVED,
          ownerActor,
          tenantActor.id,
        ),
      ).not.toThrow();
      expect(() =>
        assertTicketStatusTransition(
          TicketStatus.RESOLVED,
          TicketStatus.CLOSED,
          tenantActor,
          tenantActor.id,
        ),
      ).not.toThrow();
      expect(() =>
        assertTicketStatusTransition(
          TicketStatus.RESOLVED,
          TicketStatus.IN_PROGRESS,
          tenantActor,
          tenantActor.id,
        ),
      ).not.toThrow();
    });

    it('throws BadRequestException for invalid transitions', () => {
      expect(() =>
        assertTicketStatusTransition(
          TicketStatus.OPEN,
          TicketStatus.CLOSED,
          ownerActor,
          tenantActor.id,
        ),
      ).toThrow(BadRequestException);
      expect(() =>
        assertTicketStatusTransition(
          TicketStatus.OPEN,
          TicketStatus.OPEN,
          ownerActor,
          tenantActor.id,
        ),
      ).toThrow(BadRequestException);
    });

    it('throws ForbiddenException for unauthorized roles on valid transitions', () => {
      expect(() =>
        assertTicketStatusTransition(
          TicketStatus.OPEN,
          TicketStatus.IN_PROGRESS,
          tenantActor,
          tenantActor.id,
        ),
      ).toThrow(ForbiddenException);
      expect(() =>
        assertTicketStatusTransition(
          TicketStatus.RESOLVED,
          TicketStatus.CLOSED,
          otherTenantActor,
          tenantActor.id,
        ),
      ).toThrow(ForbiddenException);
    });
  });

  describe('create', () => {
    it('allows a TENANT with an ACTIVE contract to create a ticket defaulting to MEDIUM and OPEN', async () => {
      prisma.room.findUnique.mockResolvedValue({
        id: roomId,
        buildingId,
        building: ownedBuilding,
        contracts: [{ id: contractId }],
      });
      const created = stripBuilding(makeTicketRecord());
      prisma.ticket.create.mockResolvedValue(created);

      const result = await service.create(
        {
          roomId,
          title: 'Air conditioner leak',
          description: 'Water dripping from AC unit in bedroom',
        },
        tenantActor,
        'req-1',
      );

      expect(result).toEqual(created);
      expect(prisma.ticket.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            roomId,
            createdBy: tenantActor.id,
            assignedTo: null,
            title: 'Air conditioner leak',
            description: 'Water dripping from AC unit in bedroom',
            priority: TicketPriority.MEDIUM,
            status: TicketStatus.OPEN,
          },
        }),
      );
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: tenantActor.id,
          action: 'tickets.create',
          resource: `tickets/${ticketId}`,
          requestId: 'req-1',
          status: 'SUCCESS',
        }),
      );
    });

    it('rejects TENANT creating a ticket for a room without an ACTIVE contract (403)', async () => {
      prisma.room.findUnique.mockResolvedValue({
        id: roomId,
        buildingId,
        building: ownedBuilding,
        contracts: [],
      });

      await expect(
        service.create(
          { roomId, title: 'Leak', description: 'Pipe leak' },
          tenantActor,
          'req-2',
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: tenantActor.id,
          action: 'tickets.create',
          requestId: 'req-2',
          status: 'DENIED',
        }),
      );
    });

    it('rejects TENANT trying to set assignedTo (403)', async () => {
      prisma.room.findUnique.mockResolvedValue({
        id: roomId,
        buildingId,
        building: ownedBuilding,
        contracts: [{ id: contractId }],
      });

      await expect(
        service.create(
          {
            roomId,
            title: 'Leak',
            description: 'Pipe leak',
            assignedTo: managerActor.id,
          },
          tenantActor,
          'req-3',
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects MANAGER creating a ticket for an unassigned building (403)', async () => {
      prisma.room.findUnique.mockResolvedValue({
        id: roomId,
        buildingId,
        building: ownedBuilding,
        contracts: [],
      });

      await expect(
        service.create(
          { roomId, title: 'Leak', description: 'Pipe leak' },
          unassignedManagerActor,
          'req-4',
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('allows OWNER to create a ticket with a valid assigned manager', async () => {
      prisma.room.findUnique.mockResolvedValue({
        id: roomId,
        buildingId,
        building: ownedBuilding,
        contracts: [],
      });
      prisma.user.findUnique.mockResolvedValue(managerActor);
      const created = stripBuilding(
        makeTicketRecord({
          createdBy: ownerActor.id,
          assignedTo: managerActor.id,
          priority: TicketPriority.HIGH,
        }),
      );
      prisma.ticket.create.mockResolvedValue(created);

      const result = await service.create(
        {
          roomId,
          title: 'Urgent wiring',
          description: 'Sparking outlet',
          priority: TicketPriority.HIGH,
          assignedTo: managerActor.id,
        },
        ownerActor,
        'req-5',
      );

      expect(result).toEqual(created);
      expect(prisma.ticket.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            createdBy: ownerActor.id,
            assignedTo: managerActor.id,
            priority: TicketPriority.HIGH,
            status: TicketStatus.OPEN,
          }),
        }),
      );
    });

    it('rejects assigning a user without access to the building (400)', async () => {
      prisma.room.findUnique.mockResolvedValue({
        id: roomId,
        buildingId,
        building: ownedBuilding,
        contracts: [],
      });
      prisma.user.findUnique.mockResolvedValue(unassignedManagerActor);

      await expect(
        service.create(
          {
            roomId,
            title: 'Leak',
            description: 'Pipe leak',
            assignedTo: unassignedManagerActor.id,
          },
          ownerActor,
          'req-6',
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('returns 404 when room does not exist', async () => {
      prisma.room.findUnique.mockResolvedValue(null);

      await expect(
        service.create(
          { roomId, title: 'Leak', description: 'Pipe leak' },
          ownerActor,
          'req-7',
        ),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('findAll', () => {
    it('scopes OWNER query to owned buildings with filters', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);
      prisma.room.findUnique.mockResolvedValue({
        id: roomId,
        buildingId,
        building: ownedBuilding,
      });
      prisma.ticket.findMany.mockResolvedValue([stripBuilding(makeTicketRecord())]);

      const query: QueryTicketsDto = {
        buildingId,
        roomId,
        status: TicketStatus.OPEN,
        priority: TicketPriority.MEDIUM,
      };
      const result = await service.findAll(query, ownerActor, 'req-8');

      expect(result).toHaveLength(1);
      expect(prisma.ticket.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            roomId,
            status: TicketStatus.OPEN,
            priority: TicketPriority.MEDIUM,
            room: {
              buildingId,
              building: { ownerId: ownerActor.id },
            },
          },
        }),
      );
    });

    it('scopes MANAGER query to assigned buildings', async () => {
      prisma.ticket.findMany.mockResolvedValue([]);

      await service.findAll({}, managerActor, 'req-9');

      expect(prisma.ticket.findMany).toHaveBeenCalledWith(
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

    it('scopes TENANT query strictly to tickets created by the tenant', async () => {
      prisma.ticket.findMany.mockResolvedValue([]);

      await service.findAll(
        { status: TicketStatus.RESOLVED },
        tenantActor,
        'req-10',
      );

      expect(prisma.ticket.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: TicketStatus.RESOLVED,
            createdBy: tenantActor.id,
          },
        }),
      );
    });

    it('denies MANAGER filtering by an unassigned building (403)', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);

      await expect(
        service.findAll({ buildingId }, unassignedManagerActor, 'req-11'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('findOne', () => {
    it('returns stripped ticket details for authorized actor', async () => {
      const record = makeTicketRecord();
      prisma.ticket.findUnique.mockResolvedValue(record);

      const result = await service.findOne(ticketId, tenantActor, 'req-12');

      expect(result).toEqual(stripBuilding(record));
      expect('building' in result.room).toBe(false);
    });

    it('returns 403 for a different TENANT', async () => {
      prisma.ticket.findUnique.mockResolvedValue(makeTicketRecord());

      await expect(
        service.findOne(ticketId, otherTenantActor, 'req-13'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('returns 403 for another OWNER', async () => {
      prisma.ticket.findUnique.mockResolvedValue(makeTicketRecord());

      await expect(
        service.findOne(ticketId, otherOwnerActor, 'req-14'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('returns 404 when ticket does not exist', async () => {
      prisma.ticket.findUnique.mockResolvedValue(null);

      await expect(
        service.findOne(ticketId, ownerActor, 'req-15'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('updateStatus', () => {
    it('transitions OPEN -> IN_PROGRESS by MANAGER and defaults assignedTo to actor', async () => {
      prisma.ticket.findUnique.mockResolvedValue(
        makeTicketRecord({ status: TicketStatus.OPEN, assignedTo: null }),
      );
      txMock.ticket.updateMany.mockResolvedValue({ count: 1 });
      const updated = stripBuilding(
        makeTicketRecord({
          status: TicketStatus.IN_PROGRESS,
          assignedTo: managerActor.id,
        }),
      );
      txMock.ticket.findUniqueOrThrow.mockResolvedValue(updated);

      const result = await service.updateStatus(
        ticketId,
        { status: TicketStatus.IN_PROGRESS },
        managerActor,
        'req-16',
      );

      expect(result).toEqual(updated);
      expect(txMock.ticket.updateMany).toHaveBeenCalledWith({
        where: { id: ticketId, status: TicketStatus.OPEN },
        data: {
          status: TicketStatus.IN_PROGRESS,
          assignedTo: managerActor.id,
        },
      });
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: managerActor.id,
          action: 'tickets.update_status',
          resource: `tickets/${ticketId}`,
          requestId: 'req-16',
          status: 'SUCCESS',
          metadata: expect.objectContaining({
            fromStatus: TicketStatus.OPEN,
            toStatus: TicketStatus.IN_PROGRESS,
          }),
        }),
      );
    });

    it('transitions OPEN -> IN_PROGRESS by OWNER', async () => {
      prisma.ticket.findUnique.mockResolvedValue(
        makeTicketRecord({ status: TicketStatus.OPEN, assignedTo: null }),
      );
      txMock.ticket.updateMany.mockResolvedValue({ count: 1 });
      const updated = stripBuilding(
        makeTicketRecord({
          status: TicketStatus.IN_PROGRESS,
          assignedTo: ownerActor.id,
        }),
      );
      txMock.ticket.findUniqueOrThrow.mockResolvedValue(updated);

      const result = await service.updateStatus(
        ticketId,
        { status: TicketStatus.IN_PROGRESS },
        ownerActor,
        'req-17',
      );

      expect(result.status).toBe(TicketStatus.IN_PROGRESS);
    });

    it('transitions IN_PROGRESS -> RESOLVED by MANAGER and OWNER', async () => {
      prisma.ticket.findUnique.mockResolvedValue(
        makeTicketRecord({
          status: TicketStatus.IN_PROGRESS,
          assignedTo: managerActor.id,
        }),
      );
      txMock.ticket.updateMany.mockResolvedValue({ count: 1 });
      const resolved = stripBuilding(
        makeTicketRecord({
          status: TicketStatus.RESOLVED,
          assignedTo: managerActor.id,
        }),
      );
      txMock.ticket.findUniqueOrThrow.mockResolvedValue(resolved);

      const resultByManager = await service.updateStatus(
        ticketId,
        { status: TicketStatus.RESOLVED },
        managerActor,
        'req-18',
      );
      expect(resultByManager.status).toBe(TicketStatus.RESOLVED);

      const resultByOwner = await service.updateStatus(
        ticketId,
        { status: TicketStatus.RESOLVED },
        ownerActor,
        'req-19',
      );
      expect(resultByOwner.status).toBe(TicketStatus.RESOLVED);
    });

    it('transitions RESOLVED -> CLOSED by creating TENANT, MANAGER, and OWNER', async () => {
      prisma.ticket.findUnique.mockResolvedValue(
        makeTicketRecord({
          status: TicketStatus.RESOLVED,
          createdBy: tenantActor.id,
          assignedTo: managerActor.id,
        }),
      );
      txMock.ticket.updateMany.mockResolvedValue({ count: 1 });
      const closed = stripBuilding(
        makeTicketRecord({
          status: TicketStatus.CLOSED,
          createdBy: tenantActor.id,
          assignedTo: managerActor.id,
        }),
      );
      txMock.ticket.findUniqueOrThrow.mockResolvedValue(closed);

      const byTenant = await service.updateStatus(
        ticketId,
        { status: TicketStatus.CLOSED },
        tenantActor,
        'req-20',
      );
      const byManager = await service.updateStatus(
        ticketId,
        { status: TicketStatus.CLOSED },
        managerActor,
        'req-21',
      );
      const byOwner = await service.updateStatus(
        ticketId,
        { status: TicketStatus.CLOSED },
        ownerActor,
        'req-22',
      );

      expect(byTenant.status).toBe(TicketStatus.CLOSED);
      expect(byManager.status).toBe(TicketStatus.CLOSED);
      expect(byOwner.status).toBe(TicketStatus.CLOSED);
    });

    it('transitions RESOLVED -> IN_PROGRESS by creating TENANT, MANAGER, and OWNER', async () => {
      prisma.ticket.findUnique.mockResolvedValue(
        makeTicketRecord({
          status: TicketStatus.RESOLVED,
          createdBy: tenantActor.id,
          assignedTo: managerActor.id,
        }),
      );
      txMock.ticket.updateMany.mockResolvedValue({ count: 1 });
      const reopened = stripBuilding(
        makeTicketRecord({
          status: TicketStatus.IN_PROGRESS,
          createdBy: tenantActor.id,
          assignedTo: managerActor.id,
        }),
      );
      txMock.ticket.findUniqueOrThrow.mockResolvedValue(reopened);

      const byTenant = await service.updateStatus(
        ticketId,
        { status: TicketStatus.IN_PROGRESS },
        tenantActor,
        'req-23',
      );
      const byManager = await service.updateStatus(
        ticketId,
        { status: TicketStatus.IN_PROGRESS },
        managerActor,
        'req-24',
      );
      const byOwner = await service.updateStatus(
        ticketId,
        { status: TicketStatus.IN_PROGRESS },
        ownerActor,
        'req-25',
      );

      expect(byTenant.status).toBe(TicketStatus.IN_PROGRESS);
      expect(byManager.status).toBe(TicketStatus.IN_PROGRESS);
      expect(byOwner.status).toBe(TicketStatus.IN_PROGRESS);
    });

    it.each<[TicketStatus, TicketStatus]>([
      [TicketStatus.OPEN, TicketStatus.CLOSED],
      [TicketStatus.OPEN, TicketStatus.RESOLVED],
      [TicketStatus.OPEN, TicketStatus.OPEN],
      [TicketStatus.IN_PROGRESS, TicketStatus.OPEN],
      [TicketStatus.IN_PROGRESS, TicketStatus.CLOSED],
      [TicketStatus.IN_PROGRESS, TicketStatus.IN_PROGRESS],
      [TicketStatus.RESOLVED, TicketStatus.OPEN],
      [TicketStatus.RESOLVED, TicketStatus.RESOLVED],
      [TicketStatus.CLOSED, TicketStatus.OPEN],
      [TicketStatus.CLOSED, TicketStatus.IN_PROGRESS],
      [TicketStatus.CLOSED, TicketStatus.RESOLVED],
      [TicketStatus.CLOSED, TicketStatus.CLOSED],
    ])(
      'rejects invalid transition %s -> %s with BadRequestException (400)',
      async (fromStatus, toStatus) => {
        prisma.ticket.findUnique.mockResolvedValue(
          makeTicketRecord({ status: fromStatus }),
        );

        await expect(
          service.updateStatus(ticketId, { status: toStatus }, managerActor, 'req-inv'),
        ).rejects.toThrow(BadRequestException);

        expect(auditLogger.log).toHaveBeenCalledWith(
          expect.objectContaining({
            userId: managerActor.id,
            action: 'tickets.update_status',
            resource: `tickets/${ticketId}`,
            status: 'FAILURE',
            metadata: expect.objectContaining({
              fromStatus,
              toStatus,
              reason: 'invalid_status_transition',
            }),
          }),
        );
      },
    );

    it('rejects TENANT attempting OPEN -> IN_PROGRESS with 403', async () => {
      prisma.ticket.findUnique.mockResolvedValue(
        makeTicketRecord({ status: TicketStatus.OPEN, createdBy: tenantActor.id }),
      );

      await expect(
        service.updateStatus(
          ticketId,
          { status: TicketStatus.IN_PROGRESS },
          tenantActor,
          'req-26',
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'DENIED',
          metadata: expect.objectContaining({
            fromStatus: TicketStatus.OPEN,
            toStatus: TicketStatus.IN_PROGRESS,
            reason: 'transition_role_forbidden',
          }),
        }),
      );
    });

    it('rejects TENANT attempting IN_PROGRESS -> RESOLVED with 403', async () => {
      prisma.ticket.findUnique.mockResolvedValue(
        makeTicketRecord({
          status: TicketStatus.IN_PROGRESS,
          createdBy: tenantActor.id,
        }),
      );

      await expect(
        service.updateStatus(
          ticketId,
          { status: TicketStatus.RESOLVED },
          tenantActor,
          'req-27',
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects a different TENANT attempting RESOLVED -> CLOSED or RESOLVED -> IN_PROGRESS with 403', async () => {
      prisma.ticket.findUnique.mockResolvedValue(
        makeTicketRecord({
          status: TicketStatus.RESOLVED,
          createdBy: tenantActor.id,
        }),
      );

      await expect(
        service.updateStatus(
          ticketId,
          { status: TicketStatus.CLOSED },
          otherTenantActor,
          'req-28',
        ),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        service.updateStatus(
          ticketId,
          { status: TicketStatus.IN_PROGRESS },
          otherTenantActor,
          'req-29',
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects unassigned MANAGER and other OWNER with 403', async () => {
      prisma.ticket.findUnique.mockResolvedValue(
        makeTicketRecord({ status: TicketStatus.OPEN }),
      );

      await expect(
        service.updateStatus(
          ticketId,
          { status: TicketStatus.IN_PROGRESS },
          unassignedManagerActor,
          'req-30',
        ),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        service.updateStatus(
          ticketId,
          { status: TicketStatus.IN_PROGRESS },
          otherOwnerActor,
          'req-31',
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects TENANT passing assignedTo on RESOLVED -> CLOSED with 403', async () => {
      prisma.ticket.findUnique.mockResolvedValue(
        makeTicketRecord({
          status: TicketStatus.RESOLVED,
          createdBy: tenantActor.id,
        }),
      );

      await expect(
        service.updateStatus(
          ticketId,
          { status: TicketStatus.CLOSED, assignedTo: managerActor.id },
          tenantActor,
          'req-32',
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('throws ConflictException when status changes concurrently', async () => {
      prisma.ticket.findUnique.mockResolvedValue(
        makeTicketRecord({ status: TicketStatus.OPEN }),
      );
      txMock.ticket.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.updateStatus(
          ticketId,
          { status: TicketStatus.IN_PROGRESS },
          managerActor,
          'req-33',
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('returns 404 when ticket does not exist', async () => {
      prisma.ticket.findUnique.mockResolvedValue(null);

      await expect(
        service.updateStatus(
          ticketId,
          { status: TicketStatus.IN_PROGRESS },
          managerActor,
          'req-34',
        ),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('DTO validation', () => {
    it('validates CreateTicketDto and UpdateTicketStatusDto', async () => {
      const invalidCreate = new CreateTicketDto();
      invalidCreate.roomId = 'not-a-uuid';
      invalidCreate.title = '';
      invalidCreate.description = '';
      const createErrors = await validate(invalidCreate);
      expect(createErrors.length).toBeGreaterThanOrEqual(3);

      const invalidStatus = new UpdateTicketStatusDto();
      invalidStatus.status = 'INVALID' as TicketStatus;
      const statusErrors = await validate(invalidStatus);
      expect(statusErrors.length).toBeGreaterThanOrEqual(1);
    });
  });
});
