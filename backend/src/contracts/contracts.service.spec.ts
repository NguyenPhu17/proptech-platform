import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ContractStatus, Prisma, RoomStatus, UserRole } from '@prisma/client';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { ContractsService } from './contracts.service';

describe('ContractsService', () => {
  let service: ContractsService;
  let tx: {
    room: {
      findUnique: jest.Mock;
      updateMany: jest.Mock;
      update: jest.Mock;
    };
    contract: {
      findFirst: jest.Mock;
      findUnique: jest.Mock;
      findUniqueOrThrow: jest.Mock;
      create: jest.Mock;
      updateMany: jest.Mock;
    };
  };
  let prisma: {
    $transaction: jest.Mock;
    building: {
      findUnique: jest.Mock;
    };
    room: {
      findUnique: jest.Mock;
    };
    user: {
      findUnique: jest.Mock;
    };
    contract: {
      findMany: jest.Mock;
      findUnique: jest.Mock;
      update: jest.Mock;
      delete: jest.Mock;
    };
  };
  let auditLogger: { log: jest.Mock };

  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  const startDate = new Date('2026-01-01T00:00:00.000Z');
  const endDate = new Date('2026-12-31T00:00:00.000Z');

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
    phone: '0907654321',
    telegramChatId: null,
    role: UserRole.TENANT,
    isActive: true,
    createdAt,
  };

  const otherTenantActor: AuthenticatedUser = {
    ...tenantActor,
    id: 'tenant-2',
    email: 'tenant2@example.com',
    fullName: 'Tenant Two',
  };

  const buildingId = '11111111-1111-1111-1111-111111111111';
  const roomId = '22222222-2222-2222-2222-222222222222';
  const contractId = '33333333-3333-3333-3333-333333333333';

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

  const sampleRoomAccess = {
    id: roomId,
    buildingId,
    status: RoomStatus.VACANT,
    building: ownedBuilding,
  };

  const sampleRoomSummary = {
    id: roomId,
    buildingId,
    code: 'P101',
    floor: 1,
    status: RoomStatus.OCCUPIED,
  };

  const sampleContract = {
    id: contractId,
    roomId,
    tenantId: tenantActor.id,
    startDate,
    endDate,
    depositAmount: new Prisma.Decimal('4500000.00'),
    monthlyRent: new Prisma.Decimal('4500000.00'),
    status: ContractStatus.ACTIVE,
    createdAt,
    room: sampleRoomSummary,
    tenant: tenantActor,
  };

  const sampleContractWithAccess = {
    ...sampleContract,
    room: {
      ...sampleRoomSummary,
      building: ownedBuilding,
    },
  };

  const createDto = {
    roomId,
    tenantId: tenantActor.id,
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    depositAmount: 4500000,
    monthlyRent: 4500000,
  };

  beforeEach(() => {
    tx = {
      room: {
        findUnique: jest.fn(),
        updateMany: jest.fn(),
        update: jest.fn(),
      },
      contract: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        findUniqueOrThrow: jest.fn(),
        create: jest.fn(),
        updateMany: jest.fn(),
      },
    };
    prisma = {
      $transaction: jest.fn((callback: (client: typeof tx) => unknown) =>
        callback(tx),
      ),
      building: {
        findUnique: jest.fn(),
      },
      room: {
        findUnique: jest.fn(),
      },
      user: {
        findUnique: jest.fn(),
      },
      contract: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
    };
    auditLogger = {
      log: jest.fn(),
    };

    service = new ContractsService(
      prisma as unknown as PrismaService,
      auditLogger as unknown as AuditLoggerService,
    );
  });

  describe('create', () => {
    it('should create ACTIVE contract inside $transaction and transition room VACANT -> OCCUPIED', async () => {
      prisma.room.findUnique.mockResolvedValue(sampleRoomAccess);
      prisma.user.findUnique.mockResolvedValue(tenantActor);
      tx.room.findUnique.mockResolvedValue({
        id: roomId,
        status: RoomStatus.VACANT,
      });
      tx.contract.findFirst.mockResolvedValue(null);
      tx.room.updateMany.mockResolvedValue({ count: 1 });
      tx.contract.create.mockResolvedValue(sampleContract);

      const result = await service.create(createDto, managerActor, 'req-1');

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(tx.room.updateMany).toHaveBeenCalledWith({
        where: { id: roomId, status: RoomStatus.VACANT },
        data: { status: RoomStatus.OCCUPIED },
      });
      expect(tx.contract.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            roomId,
            tenantId: tenantActor.id,
            startDate,
            endDate,
            depositAmount: 4500000,
            monthlyRent: 4500000,
            status: ContractStatus.ACTIVE,
          },
        }),
      );
      expect(result).toEqual(sampleContract);
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: managerActor.id,
        action: 'contracts.create',
        resource: `contracts/${contractId}`,
        requestId: 'req-1',
        status: 'SUCCESS',
        metadata: {
          buildingId,
          roomId,
          tenantId: tenantActor.id,
          status: ContractStatus.ACTIVE,
        },
      });
    });

    it('should throw ConflictException when room is already OCCUPIED', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...sampleRoomAccess,
        status: RoomStatus.OCCUPIED,
      });
      prisma.user.findUnique.mockResolvedValue(tenantActor);
      tx.room.findUnique.mockResolvedValue({
        id: roomId,
        status: RoomStatus.OCCUPIED,
      });

      await expect(
        service.create(createDto, managerActor, 'req-2'),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(tx.room.updateMany).not.toHaveBeenCalled();
      expect(tx.contract.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: managerActor.id,
          action: 'contracts.create',
          status: 'FAILURE',
          metadata: expect.objectContaining({
            reason: 'room_unavailable_or_active_contract',
          }),
        }),
      );
    });

    it('should throw ConflictException when room is in MAINTENANCE', async () => {
      prisma.room.findUnique.mockResolvedValue(sampleRoomAccess);
      prisma.user.findUnique.mockResolvedValue(tenantActor);
      tx.room.findUnique.mockResolvedValue({
        id: roomId,
        status: RoomStatus.MAINTENANCE,
      });

      await expect(
        service.create(createDto, ownerActor, 'req-3'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(tx.contract.create).not.toHaveBeenCalled();
    });

    it('should throw ConflictException when room already has an ACTIVE contract', async () => {
      prisma.room.findUnique.mockResolvedValue(sampleRoomAccess);
      prisma.user.findUnique.mockResolvedValue(tenantActor);
      tx.room.findUnique.mockResolvedValue({
        id: roomId,
        status: RoomStatus.VACANT,
      });
      tx.contract.findFirst.mockResolvedValue({ id: 'existing-active-id' });

      await expect(
        service.create(createDto, ownerActor, 'req-4'),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(tx.room.updateMany).not.toHaveBeenCalled();
      expect(tx.contract.create).not.toHaveBeenCalled();
    });

    it('should throw ConflictException when conditional room update loses a race condition', async () => {
      prisma.room.findUnique.mockResolvedValue(sampleRoomAccess);
      prisma.user.findUnique.mockResolvedValue(tenantActor);
      tx.room.findUnique.mockResolvedValue({
        id: roomId,
        status: RoomStatus.VACANT,
      });
      tx.contract.findFirst.mockResolvedValue(null);
      tx.room.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.create(createDto, ownerActor, 'req-5'),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(tx.contract.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'contracts.create',
          status: 'FAILURE',
        }),
      );
    });

    it('should throw BadRequestException when endDate <= startDate', async () => {
      await expect(
        service.create(
          {
            ...createDto,
            startDate: '2026-06-01',
            endDate: '2026-06-01',
          },
          ownerActor,
          'req-6',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.create(
          {
            ...createDto,
            startDate: '2026-06-02',
            endDate: '2026-06-01',
          },
          ownerActor,
          'req-7',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.create(
          {
            ...createDto,
            startDate: '2026-06-01T00:00:00.000Z',
            endDate: '2026-06-01T12:00:00.000Z',
          },
          ownerActor,
          'req-8',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(prisma.room.findUnique).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException when room does not exist', async () => {
      prisma.room.findUnique.mockResolvedValue(null);

      await expect(
        service.create(createDto, ownerActor, 'req-9'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('should throw ForbiddenException when MANAGER creates contract in unassigned building', async () => {
      prisma.room.findUnique.mockResolvedValue({
        ...sampleRoomAccess,
        building: unassignedBuilding,
      });

      await expect(
        service.create(createDto, managerActor, 'req-10'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: managerActor.id,
          action: 'contracts.create',
          status: 'DENIED',
        }),
      );
    });

    it('should throw ForbiddenException when TENANT attempts to create a contract', async () => {
      await expect(
        service.create(createDto, tenantActor, 'req-11'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prisma.room.findUnique).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: tenantActor.id,
          action: 'contracts.create',
          status: 'DENIED',
        }),
      );
    });

    it('should throw NotFoundException when tenant user does not exist', async () => {
      prisma.room.findUnique.mockResolvedValue(sampleRoomAccess);
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.create(createDto, ownerActor, 'req-12'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when target user is not a TENANT', async () => {
      prisma.room.findUnique.mockResolvedValue(sampleRoomAccess);
      prisma.user.findUnique.mockResolvedValue(managerActor);

      await expect(
        service.create(
          { ...createDto, tenantId: managerActor.id },
          ownerActor,
          'req-13',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when tenant account is inactive', async () => {
      prisma.room.findUnique.mockResolvedValue(sampleRoomAccess);
      prisma.user.findUnique.mockResolvedValue({
        ...tenantActor,
        isActive: false,
      });

      await expect(
        service.create(createDto, ownerActor, 'req-14'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    it('should scope OWNER queries to owned buildings and apply filters', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);
      prisma.contract.findMany.mockResolvedValue([sampleContract]);

      const result = await service.findAll(
        {
          buildingId,
          roomId,
          tenantId: tenantActor.id,
          status: ContractStatus.ACTIVE,
        },
        ownerActor,
        'req-15',
      );

      expect(prisma.contract.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            roomId,
            tenantId: tenantActor.id,
            status: ContractStatus.ACTIVE,
            room: {
              buildingId,
              building: { ownerId: ownerActor.id },
            },
          },
          orderBy: { createdAt: 'desc' },
        }),
      );
      expect(result).toEqual([sampleContract]);
    });

    it('should throw ForbiddenException when OWNER queries another owners buildingId', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);

      await expect(
        service.findAll({ buildingId }, otherOwnerActor, 'req-16'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.contract.findMany).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException when filtering by non-existent buildingId', async () => {
      prisma.building.findUnique.mockResolvedValue(null);

      await expect(
        service.findAll({ buildingId }, ownerActor, 'req-17'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('should scope MANAGER queries to assigned buildings', async () => {
      prisma.building.findUnique.mockResolvedValue(ownedBuilding);
      prisma.contract.findMany.mockResolvedValue([sampleContract]);

      await service.findAll(
        { buildingId, status: ContractStatus.ACTIVE },
        managerActor,
        'req-18',
      );

      expect(prisma.contract.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: ContractStatus.ACTIVE,
            room: {
              buildingId,
              building: {
                managers: {
                  some: {
                    managerId: managerActor.id,
                  },
                },
              },
            },
          },
        }),
      );
    });

    it('should throw ForbiddenException when MANAGER queries unassigned buildingId', async () => {
      prisma.building.findUnique.mockResolvedValue(unassignedBuilding);

      await expect(
        service.findAll({ buildingId }, managerActor, 'req-19'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.contract.findMany).not.toHaveBeenCalled();
    });

    it('should scope TENANT queries strictly to own contracts', async () => {
      prisma.contract.findMany.mockResolvedValue([sampleContract]);

      const result = await service.findAll(
        { status: ContractStatus.ACTIVE },
        tenantActor,
        'req-20',
      );

      expect(prisma.contract.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            tenantId: tenantActor.id,
            status: ContractStatus.ACTIVE,
          },
        }),
      );
      expect(result).toEqual([sampleContract]);
    });

    it('should throw ForbiddenException when TENANT filters by another tenantId', async () => {
      await expect(
        service.findAll({ tenantId: otherTenantActor.id }, tenantActor, 'req-21'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prisma.contract.findMany).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: tenantActor.id,
          action: 'contracts.list',
          status: 'DENIED',
        }),
      );
    });
  });

  describe('findOne', () => {
    it('should allow owning OWNER, assigned MANAGER, and contract TENANT to view contract', async () => {
      prisma.contract.findUnique.mockResolvedValue(sampleContractWithAccess);

      await expect(
        service.findOne(contractId, ownerActor, 'req-22'),
      ).resolves.toEqual(sampleContract);
      await expect(
        service.findOne(contractId, managerActor, 'req-23'),
      ).resolves.toEqual(sampleContract);
      await expect(
        service.findOne(contractId, tenantActor, 'req-24'),
      ).resolves.toEqual(sampleContract);
    });

    it('should throw ForbiddenException for unrelated TENANT or unassigned MANAGER', async () => {
      prisma.contract.findUnique.mockResolvedValue(sampleContractWithAccess);

      await expect(
        service.findOne(contractId, otherTenantActor, 'req-25'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      prisma.contract.findUnique.mockResolvedValue({
        ...sampleContractWithAccess,
        room: { ...sampleRoomSummary, building: unassignedBuilding },
      });

      await expect(
        service.findOne(contractId, managerActor, 'req-26'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should throw NotFoundException when contract does not exist', async () => {
      prisma.contract.findUnique.mockResolvedValue(null);

      await expect(
        service.findOne('missing-id', ownerActor, 'req-27'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('update', () => {
    it('should update ACTIVE contract and emit SUCCESS audit log', async () => {
      const updatedEndDate = new Date('2027-06-30T00:00:00.000Z');
      const updated = {
        ...sampleContract,
        endDate: updatedEndDate,
        monthlyRent: new Prisma.Decimal('5000000.00'),
      };
      prisma.contract.findUnique.mockResolvedValue(sampleContractWithAccess);
      prisma.contract.update.mockResolvedValue(updated);

      const result = await service.update(
        contractId,
        { endDate: '2027-06-30', monthlyRent: 5000000 },
        managerActor,
        'req-28',
      );

      expect(prisma.contract.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: contractId },
          data: {
            endDate: updatedEndDate,
            monthlyRent: 5000000,
          },
        }),
      );
      expect(result).toEqual(updated);
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: managerActor.id,
        action: 'contracts.update',
        resource: `contracts/${contractId}`,
        requestId: 'req-28',
        status: 'SUCCESS',
        metadata: {
          updatedFields: ['endDate', 'monthlyRent'],
        },
      });
    });

    it('should throw BadRequestException when updating TERMINATED or EXPIRED contract', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        ...sampleContractWithAccess,
        status: ContractStatus.TERMINATED,
      });

      await expect(
        service.update(contractId, { monthlyRent: 5000000 }, ownerActor, 'req-29'),
      ).rejects.toBeInstanceOf(BadRequestException);

      prisma.contract.findUnique.mockResolvedValue({
        ...sampleContractWithAccess,
        status: ContractStatus.EXPIRED,
      });

      await expect(
        service.update(contractId, { monthlyRent: 5000000 }, ownerActor, 'req-30'),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(prisma.contract.update).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when updated endDate <= startDate', async () => {
      prisma.contract.findUnique.mockResolvedValue(sampleContractWithAccess);

      await expect(
        service.update(contractId, { endDate: '2026-01-01' }, ownerActor, 'req-31'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.contract.update).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException when TENANT attempts to update contract', async () => {
      await expect(
        service.update(contractId, { monthlyRent: 100 }, tenantActor, 'req-32'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.contract.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('terminate', () => {
    it('should terminate ACTIVE contract inside $transaction and revert room to VACANT', async () => {
      const terminatedContract = {
        ...sampleContract,
        status: ContractStatus.TERMINATED,
        room: {
          ...sampleRoomSummary,
          status: RoomStatus.VACANT,
        },
      };
      prisma.contract.findUnique.mockResolvedValue(sampleContractWithAccess);
      tx.contract.findUnique.mockResolvedValue({
        id: contractId,
        roomId,
        status: ContractStatus.ACTIVE,
      });
      tx.contract.updateMany.mockResolvedValue({ count: 1 });
      tx.room.update.mockResolvedValue({
        id: roomId,
        status: RoomStatus.VACANT,
      });
      tx.contract.findUniqueOrThrow.mockResolvedValue(terminatedContract);

      const result = await service.terminate(contractId, managerActor, 'req-33');

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(tx.contract.updateMany).toHaveBeenCalledWith({
        where: { id: contractId, status: ContractStatus.ACTIVE },
        data: { status: ContractStatus.TERMINATED },
      });
      expect(tx.room.update).toHaveBeenCalledWith({
        where: { id: roomId },
        data: { status: RoomStatus.VACANT },
      });
      expect(result).toEqual(terminatedContract);
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: managerActor.id,
        action: 'contracts.terminate',
        resource: `contracts/${contractId}`,
        requestId: 'req-33',
        status: 'SUCCESS',
        metadata: {
          buildingId,
          roomId,
          tenantId: tenantActor.id,
          status: ContractStatus.TERMINATED,
        },
      });
    });

    it('should throw ConflictException when terminating an already TERMINATED or EXPIRED contract', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        ...sampleContractWithAccess,
        status: ContractStatus.TERMINATED,
      });
      tx.contract.findUnique.mockResolvedValue({
        id: contractId,
        roomId,
        status: ContractStatus.TERMINATED,
      });

      await expect(
        service.terminate(contractId, managerActor, 'req-34'),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(tx.contract.updateMany).not.toHaveBeenCalled();
      expect(tx.room.update).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: managerActor.id,
          action: 'contracts.terminate',
          status: 'FAILURE',
        }),
      );
    });

    it('should throw ConflictException when conditional contract update loses race condition', async () => {
      prisma.contract.findUnique.mockResolvedValue(sampleContractWithAccess);
      tx.contract.findUnique.mockResolvedValue({
        id: contractId,
        roomId,
        status: ContractStatus.ACTIVE,
      });
      tx.contract.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.terminate(contractId, ownerActor, 'req-35'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(tx.room.update).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException when TENANT attempts to terminate contract', async () => {
      await expect(
        service.terminate(contractId, tenantActor, 'req-36'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.contract.findUnique).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException when MANAGER is unassigned to building', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        ...sampleContractWithAccess,
        room: { ...sampleRoomSummary, building: unassignedBuilding },
      });

      await expect(
        service.terminate(contractId, managerActor, 'req-37'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('should delete a TERMINATED contract and emit SUCCESS audit log', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        ...sampleContractWithAccess,
        status: ContractStatus.TERMINATED,
      });
      prisma.contract.delete.mockResolvedValue(sampleContract);

      const result = await service.remove(contractId, ownerActor, 'req-38');

      expect(result).toEqual({ id: contractId, deleted: true });
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'contracts.delete',
        resource: `contracts/${contractId}`,
        requestId: 'req-38',
        status: 'SUCCESS',
      });
    });

    it('should throw ConflictException when attempting to delete an ACTIVE contract', async () => {
      prisma.contract.findUnique.mockResolvedValue(sampleContractWithAccess);

      await expect(
        service.remove(contractId, ownerActor, 'req-39'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.contract.delete).not.toHaveBeenCalled();
    });

    it('should throw ConflictException on Prisma P2003 foreign key constraint', async () => {
      prisma.contract.findUnique.mockResolvedValue({
        ...sampleContractWithAccess,
        status: ContractStatus.TERMINATED,
      });
      prisma.contract.delete.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('FK constraint', {
          code: 'P2003',
          clientVersion: '6.19.3',
        }),
      );

      await expect(
        service.remove(contractId, ownerActor, 'req-40'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'contracts.delete',
          status: 'FAILURE',
          metadata: { reason: 'has_related_records' },
        }),
      );
    });

    it('should throw ForbiddenException when TENANT attempts to delete contract', async () => {
      await expect(
        service.remove(contractId, tenantActor, 'req-41'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.contract.findUnique).not.toHaveBeenCalled();
    });
  });
});
