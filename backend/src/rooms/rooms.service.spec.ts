import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ContractStatus, Prisma, RoomStatus, UserRole } from '@prisma/client';
import { validate } from 'class-validator';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateRoomDto } from './dto/create-room.dto';
import { RoomsService } from './rooms.service';

describe('RoomsService', () => {
  let service: RoomsService;
  let prisma: {
    building: {
      findUnique: jest.Mock;
    };
    room: {
      create: jest.Mock;
      findMany: jest.Mock;
      findUnique: jest.Mock;
      update: jest.Mock;
      delete: jest.Mock;
    };
    contract: {
      findFirst: jest.Mock;
    };
  };
  let auditLogger: { log: jest.Mock };

  const createdAt = new Date('2026-01-01T00:00:00.000Z');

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

  const buildingId = '11111111-1111-1111-1111-111111111111';
  const roomId = '22222222-2222-2222-2222-222222222222';

  const ownedBuilding = {
    id: buildingId,
    ownerId: ownerActor.id,
    managers: [{ managerId: managerActor.id }],
  };

  const unassignedBuilding = {
    id: buildingId,
    ownerId: ownerActor.id,
    managers: [],
  };

  const sampleRoom = {
    id: roomId,
    buildingId,
    code: 'P101',
    floor: 1,
    areaSqm: new Prisma.Decimal('25.00'),
    baseRent: new Prisma.Decimal('4500000.00'),
    status: RoomStatus.VACANT,
  };

  beforeEach(() => {
    prisma = {
      building: {
        findUnique: jest.fn(),
      },
      room: {
        create: jest.fn(),
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      contract: {
        findFirst: jest.fn(),
      },
    };
    auditLogger = {
      log: jest.fn(),
    };

    service = new RoomsService(
      prisma as unknown as PrismaService,
      auditLogger as unknown as AuditLoggerService,
    );
  });

  describe('create', () => {
    it('should allow OWNER to create a room with trimmed code and default VACANT status', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);
      prisma.room.findUnique.mockResolvedValue(null);
      prisma.room.create.mockResolvedValue(sampleRoom);

      const result = await service.create(
        {
          buildingId,
          code: '  P101  ',
          floor: 1,
          areaSqm: 25,
          baseRent: 4500000,
        },
        ownerActor,
        'req-1',
      );

      expect(prisma.room.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            buildingId,
            code: 'P101',
            floor: 1,
            areaSqm: 25,
            baseRent: 4500000,
            status: RoomStatus.VACANT,
          },
        }),
      );
      expect(result).toEqual(sampleRoom);
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'rooms.create',
        resource: `rooms/${roomId}`,
        requestId: 'req-1',
        status: 'SUCCESS',
        metadata: {
          buildingId,
          code: 'P101',
          floor: 1,
          status: RoomStatus.VACANT,
        },
      });
    });

    it('should allow assigned MANAGER to create a room with explicit status', async () => {
      const maintenanceRoom = { ...sampleRoom, status: RoomStatus.MAINTENANCE };
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);
      prisma.room.findUnique.mockResolvedValue(null);
      prisma.room.create.mockResolvedValue(maintenanceRoom);

      const result = await service.create(
        {
          buildingId,
          code: 'P101',
          floor: 1,
          areaSqm: 25,
          baseRent: 4500000,
          status: RoomStatus.MAINTENANCE,
        },
        managerActor,
        'req-2',
      );

      expect(result).toEqual(maintenanceRoom);
      expect(prisma.room.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: RoomStatus.MAINTENANCE,
          }),
        }),
      );
    });

    it('should throw ForbiddenException when MANAGER creates room in unassigned building', async () => {
      prisma.building.findUnique.mockResolvedValue(unassignedBuilding);

      await expect(
        service.create(
          {
            buildingId,
            code: 'P101',
            floor: 1,
            areaSqm: 25,
            baseRent: 4500000,
          },
          managerActor,
          'req-3',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prisma.room.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: managerActor.id,
          action: 'rooms.create',
          resource: `buildings/${buildingId}`,
          status: 'DENIED',
        }),
      );
    });

    it('should throw ForbiddenException when OWNER creates room in another owners building', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);

      await expect(
        service.create(
          {
            buildingId,
            code: 'P101',
            floor: 1,
            areaSqm: 25,
            baseRent: 4500000,
          },
          otherOwnerActor,
          'req-4',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.room.create).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException when TENANT attempts to create a room', async () => {
      await expect(
        service.create(
          {
            buildingId,
            code: 'P101',
            floor: 1,
            areaSqm: 25,
            baseRent: 4500000,
          },
          tenantActor,
          'req-5',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prisma.building.findUnique).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: tenantActor.id,
          action: 'rooms.create',
          status: 'DENIED',
        }),
      );
    });

    it('should throw NotFoundException when building does not exist', async () => {
      prisma.building.findUnique.mockResolvedValue(null);

      await expect(
        service.create(
          {
            buildingId,
            code: 'P101',
            floor: 1,
            areaSqm: 25,
            baseRent: 4500000,
          },
          ownerActor,
          'req-6',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('should throw ConflictException when room code already exists in building', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);
      prisma.room.findUnique.mockResolvedValue({ id: roomId });

      await expect(
        service.create(
          {
            buildingId,
            code: ' P101 ',
            floor: 1,
            areaSqm: 25,
            baseRent: 4500000,
          },
          ownerActor,
          'req-7',
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.room.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ownerActor.id,
          action: 'rooms.create',
          status: 'FAILURE',
          metadata: expect.objectContaining({
            reason: 'duplicate_room_code',
          }),
        }),
      );
    });

    it('should throw ConflictException on Prisma P2002 race condition', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);
      prisma.room.findUnique.mockResolvedValue(null);
      prisma.room.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: '6.19.3',
        }),
      );

      await expect(
        service.create(
          {
            buildingId,
            code: 'P101',
            floor: 1,
            areaSqm: 25,
            baseRent: 4500000,
          },
          ownerActor,
          'req-8',
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ownerActor.id,
          action: 'rooms.create',
          status: 'FAILURE',
        }),
      );
    });
    it('should throw BadRequestException and log FAILURE when creating a room with OCCUPIED status', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);

      await expect(
        service.create(
          {
            buildingId,
            code: 'P101',
            floor: 1,
            areaSqm: 25,
            baseRent: 4500000,
            status: RoomStatus.OCCUPIED,
          },
          ownerActor,
          'req-8b',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(prisma.room.findUnique).not.toHaveBeenCalled();
      expect(prisma.room.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ownerActor.id,
          action: 'rooms.create',
          resource: `buildings/${buildingId}/rooms`,
          requestId: 'req-8b',
          status: 'FAILURE',
          metadata: expect.objectContaining({
            buildingId,
            requestedStatus: RoomStatus.OCCUPIED,
            reason: 'cannot_create_occupied_room',
          }),
        }),
      );
    });

    it('should reject OCCUPIED status in CreateRoomDto validation', async () => {
      const dto = Object.assign(new CreateRoomDto(), {
        buildingId: '11111111-1111-4111-8111-111111111111',
        code: 'P101',
        floor: 1,
        areaSqm: 25,
        baseRent: 4500000,
        status: RoomStatus.OCCUPIED,
      });

      const errors = await validate(dto);
      expect(errors.map((err) => err.property)).toEqual(['status']);
    });

    it('should accept VACANT and MAINTENANCE statuses in CreateRoomDto validation', async () => {
      for (const status of [RoomStatus.VACANT, RoomStatus.MAINTENANCE]) {
        const dto = Object.assign(new CreateRoomDto(), {
          buildingId: '11111111-1111-4111-8111-111111111111',
          code: 'P101',
          floor: 1,
          areaSqm: 25,
          baseRent: 4500000,
          status,
        });

        const errors = await validate(dto);
        expect(errors).toHaveLength(0);
      }
    });
  });

  describe('findAll', () => {
    it('should scope rooms to ownerId and apply status filter for OWNER', async () => {
      prisma.room.findMany.mockResolvedValue([sampleRoom]);

      const result = await service.findAll(
        { status: RoomStatus.VACANT },
        ownerActor,
        'req-9',
      );

      expect(prisma.room.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: RoomStatus.VACANT,
            building: { ownerId: ownerActor.id },
          },
          orderBy: [{ buildingId: 'asc' }, { code: 'asc' }],
        }),
      );
      expect(result).toEqual([sampleRoom]);
    });

    it('should verify building ownership when OWNER filters by buildingId', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);
      prisma.room.findMany.mockResolvedValue([sampleRoom]);

      const result = await service.findAll(
        { buildingId, status: RoomStatus.VACANT },
        ownerActor,
        'req-10',
      );

      expect(prisma.building.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: buildingId } }),
      );
      expect(prisma.room.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            buildingId,
            status: RoomStatus.VACANT,
            building: { ownerId: ownerActor.id },
          },
        }),
      );
      expect(result).toEqual([sampleRoom]);
    });

    it('should allow assigned MANAGER to list rooms with buildingId and status filters', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);
      prisma.room.findMany.mockResolvedValue([sampleRoom]);

      const result = await service.findAll(
        { buildingId, status: RoomStatus.VACANT },
        managerActor,
        'req-11',
      );

      expect(prisma.room.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            buildingId,
            status: RoomStatus.VACANT,
            building: {
              managers: {
                some: {
                  managerId: managerActor.id,
                },
              },
            },
          },
        }),
      );
      expect(result).toEqual([sampleRoom]);
    });

    it('should throw ForbiddenException when MANAGER filters by unassigned buildingId', async () => {
      prisma.building.findUnique.mockResolvedValue(unassignedBuilding);

      await expect(
        service.findAll({ buildingId }, managerActor, 'req-12'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prisma.room.findMany).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: managerActor.id,
          action: 'rooms.list',
          resource: `buildings/${buildingId}`,
          status: 'DENIED',
        }),
      );
    });

    it('should scope TENANT query strictly to ACTIVE contracts of that tenant', async () => {
      prisma.room.findMany.mockResolvedValue([sampleRoom]);

      const result = await service.findAll(
        { buildingId, status: RoomStatus.OCCUPIED },
        tenantActor,
        'req-13',
      );

      expect(prisma.room.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            buildingId,
            status: RoomStatus.OCCUPIED,
            contracts: {
              some: {
                tenantId: tenantActor.id,
                status: ContractStatus.ACTIVE,
              },
            },
          },
        }),
      );
      expect(result).toEqual([sampleRoom]);
    });
  });

  describe('findOne', () => {
    it('should return room details for owning OWNER', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...sampleRoom,
        building: ownedBuilding,
        contracts: [],
      });

      const result = await service.findOne(roomId, ownerActor, 'req-14');

      expect(result).toEqual(sampleRoom);
    });

    it('should return room details for assigned MANAGER', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...sampleRoom,
        building: ownedBuilding,
        contracts: [],
      });

      const result = await service.findOne(roomId, managerActor, 'req-15');

      expect(result).toEqual(sampleRoom);
    });

    it('should allow TENANT to view a room with their ACTIVE contract', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...sampleRoom,
        status: RoomStatus.OCCUPIED,
        building: ownedBuilding,
        contracts: [{ id: 'contract-1' }],
      });

      const result = await service.findOne(roomId, tenantActor, 'req-16');

      expect(result).toEqual({
        ...sampleRoom,
        status: RoomStatus.OCCUPIED,
      });
      expect(prisma.room.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: roomId },
          select: expect.objectContaining({
            contracts: {
              where: {
                tenantId: tenantActor.id,
                status: ContractStatus.ACTIVE,
              },
              select: { id: true },
            },
          }),
        }),
      );
    });

    it('should throw ForbiddenException when TENANT views a room without an ACTIVE contract', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...sampleRoom,
        building: ownedBuilding,
        contracts: [],
      });

      await expect(
        service.findOne(roomId, tenantActor, 'req-17'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: tenantActor.id,
          action: 'rooms.read',
          resource: `rooms/${roomId}`,
          status: 'DENIED',
        }),
      );
    });

    it('should throw ForbiddenException when unassigned MANAGER views room', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...sampleRoom,
        building: unassignedBuilding,
        contracts: [],
      });

      await expect(
        service.findOne(roomId, managerActor, 'req-18'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should throw NotFoundException when room does not exist', async () => {
      prisma.room.findUnique.mockResolvedValue(null);

      await expect(
        service.findOne('missing-room', ownerActor, 'req-19'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('update', () => {
    it('should allow assigned MANAGER to update room and emit SUCCESS audit log', async () => {
      const updated = {
        ...sampleRoom,
        code: 'P102',
        baseRent: new Prisma.Decimal('5000000.00'),
        status: RoomStatus.MAINTENANCE,
      };
      prisma.room.findUnique
        .mockResolvedValueOnce({
          ...sampleRoom,
          building: ownedBuilding,
        })
        .mockResolvedValueOnce(null);
      prisma.contract.findFirst.mockResolvedValue(null);
      prisma.room.update.mockResolvedValue(updated);

      const result = await service.update(
        roomId,
        { code: '  P102  ', baseRent: 5000000, status: RoomStatus.MAINTENANCE },
        managerActor,
        'req-20',
      );

      expect(prisma.room.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: roomId },
          data: {
            code: 'P102',
            baseRent: 5000000,
            status: RoomStatus.MAINTENANCE,
          },
        }),
      );
      expect(result).toEqual(updated);
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: managerActor.id,
        action: 'rooms.update',
        resource: `rooms/${roomId}`,
        requestId: 'req-20',
        status: 'SUCCESS',
        metadata: {
          updatedFields: ['code', 'baseRent', 'status'],
        },
      });
    });

    it('should throw ConflictException when updating to a duplicate code in same building', async () => {
      prisma.room.findUnique
        .mockResolvedValueOnce({
          ...sampleRoom,
          building: ownedBuilding,
        })
        .mockResolvedValueOnce({ id: 'other-room-id' });

      await expect(
        service.update(roomId, { code: 'P102' }, ownerActor, 'req-21'),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.room.update).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ownerActor.id,
          action: 'rooms.update',
          status: 'FAILURE',
          metadata: expect.objectContaining({
            reason: 'duplicate_room_code',
          }),
        }),
      );
    });

    it('should throw ConflictException on Prisma P2002 during update', async () => {
      prisma.room.findUnique
        .mockResolvedValueOnce({
          ...sampleRoom,
          building: ownedBuilding,
        })
        .mockResolvedValueOnce(null);
      prisma.room.update.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: '6.19.3',
        }),
      );

      await expect(
        service.update(roomId, { code: 'P102' }, ownerActor, 'req-22'),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('should throw ForbiddenException when unassigned MANAGER updates room', async () => {
      prisma.room.findUnique.mockResolvedValueOnce({
        ...sampleRoom,
        building: unassignedBuilding,
      });

      await expect(
        service.update(roomId, { floor: 2 }, managerActor, 'req-23'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.room.update).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException when TENANT attempts to update room', async () => {
      await expect(
        service.update(roomId, { floor: 2 }, tenantActor, 'req-24'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.room.findUnique).not.toHaveBeenCalled();
    });

    it('should reject changing status to VACANT when room has an ACTIVE contract', async () => {
      prisma.room.findUnique.mockResolvedValueOnce({
        ...sampleRoom,
        status: RoomStatus.OCCUPIED,
        building: ownedBuilding,
      });
      prisma.contract.findFirst.mockResolvedValue({ id: 'contract-active-1' });

      await expect(
        service.update(
          roomId,
          { status: RoomStatus.VACANT },
          ownerActor,
          'req-24a',
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.room.update).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ownerActor.id,
          action: 'rooms.update',
          resource: `rooms/${roomId}`,
          requestId: 'req-24a',
          status: 'FAILURE',
          metadata: expect.objectContaining({
            currentStatus: RoomStatus.OCCUPIED,
            requestedStatus: RoomStatus.VACANT,
            activeContractId: 'contract-active-1',
            reason: 'room_has_active_contract',
          }),
        }),
      );
    });

    it('should reject changing status to MAINTENANCE when room has an ACTIVE contract', async () => {
      prisma.room.findUnique.mockResolvedValueOnce({
        ...sampleRoom,
        status: RoomStatus.OCCUPIED,
        building: ownedBuilding,
      });
      prisma.contract.findFirst.mockResolvedValue({ id: 'contract-active-1' });

      await expect(
        service.update(
          roomId,
          { status: RoomStatus.MAINTENANCE },
          managerActor,
          'req-24b',
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.room.update).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: managerActor.id,
          action: 'rooms.update',
          resource: `rooms/${roomId}`,
          requestId: 'req-24b',
          status: 'FAILURE',
          metadata: expect.objectContaining({
            requestedStatus: RoomStatus.MAINTENANCE,
            reason: 'room_has_active_contract',
          }),
        }),
      );
    });

    it('should reject changing status to OCCUPIED when room has no ACTIVE contract', async () => {
      prisma.room.findUnique.mockResolvedValueOnce({
        ...sampleRoom,
        status: RoomStatus.VACANT,
        building: ownedBuilding,
      });
      prisma.contract.findFirst.mockResolvedValue(null);

      await expect(
        service.update(
          roomId,
          { status: RoomStatus.OCCUPIED },
          ownerActor,
          'req-24c',
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.room.update).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ownerActor.id,
          action: 'rooms.update',
          resource: `rooms/${roomId}`,
          requestId: 'req-24c',
          status: 'FAILURE',
          metadata: expect.objectContaining({
            currentStatus: RoomStatus.VACANT,
            requestedStatus: RoomStatus.OCCUPIED,
            reason: 'no_active_contract_for_occupied_status',
          }),
        }),
      );
    });

    it('should allow keeping status OCCUPIED when room has an ACTIVE contract', async () => {
      const occupiedRoom = {
        ...sampleRoom,
        status: RoomStatus.OCCUPIED,
        baseRent: new Prisma.Decimal('4800000.00'),
      };
      prisma.room.findUnique.mockResolvedValueOnce({
        ...sampleRoom,
        status: RoomStatus.OCCUPIED,
        building: ownedBuilding,
      });
      prisma.contract.findFirst.mockResolvedValue({ id: 'contract-active-1' });
      prisma.room.update.mockResolvedValue(occupiedRoom);

      const result = await service.update(
        roomId,
        { baseRent: 4800000, status: RoomStatus.OCCUPIED },
        ownerActor,
        'req-24d',
      );

      expect(result).toEqual(occupiedRoom);
      expect(prisma.room.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: roomId },
          data: { baseRent: 4800000, status: RoomStatus.OCCUPIED },
        }),
      );
    });

    it('should skip active contract check when status is not provided', async () => {
      const updated = { ...sampleRoom, floor: 3 };
      prisma.room.findUnique.mockResolvedValueOnce({
        ...sampleRoom,
        building: ownedBuilding,
      });
      prisma.room.update.mockResolvedValue(updated);

      const result = await service.update(
        roomId,
        { floor: 3 },
        ownerActor,
        'req-24e',
      );

      expect(result).toEqual(updated);
      expect(prisma.contract.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('should allow owning OWNER to delete room and emit SUCCESS audit log', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...sampleRoom,
        building: ownedBuilding,
      });
      prisma.room.delete.mockResolvedValue(sampleRoom);

      const result = await service.remove(roomId, ownerActor, 'req-25');

      expect(result).toEqual({ id: roomId, deleted: true });
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'rooms.delete',
        resource: `rooms/${roomId}`,
        requestId: 'req-25',
        status: 'SUCCESS',
      });
    });

    it('should allow assigned MANAGER to delete room', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...sampleRoom,
        building: ownedBuilding,
      });
      prisma.room.delete.mockResolvedValue(sampleRoom);

      const result = await service.remove(roomId, managerActor, 'req-26');

      expect(result).toEqual({ id: roomId, deleted: true });
    });

    it('should throw ForbiddenException when unassigned MANAGER deletes room', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...sampleRoom,
        building: unassignedBuilding,
      });

      await expect(
        service.remove(roomId, managerActor, 'req-27'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.room.delete).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException when TENANT attempts to delete room', async () => {
      await expect(
        service.remove(roomId, tenantActor, 'req-28'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.room.findUnique).not.toHaveBeenCalled();
    });

    it('should throw ConflictException on Prisma P2003 foreign key constraint', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...sampleRoom,
        building: ownedBuilding,
      });
      prisma.room.delete.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('FK constraint', {
          code: 'P2003',
          clientVersion: '6.19.3',
        }),
      );

      await expect(
        service.remove(roomId, ownerActor, 'req-29'),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ownerActor.id,
          action: 'rooms.delete',
          status: 'FAILURE',
          metadata: { reason: 'has_related_records' },
        }),
      );
    });
  });
});
