import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { BuildingsService } from './buildings.service';

describe('BuildingsService', () => {
  let service: BuildingsService;
  let prisma: {
    building: {
      create: jest.Mock;
      findMany: jest.Mock;
      findUnique: jest.Mock;
      update: jest.Mock;
      delete: jest.Mock;
    };
    user: {
      findUnique: jest.Mock;
    };
    buildingManager: {
      findUnique: jest.Mock;
      create: jest.Mock;
      delete: jest.Mock;
    };
    room: {
      count: jest.Mock;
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

  const sampleBuilding = {
    id: 'building-1',
    name: 'Building A',
    address: '123 Le Loi',
    ownerId: ownerActor.id,
    electricityUnitPrice: new Prisma.Decimal('3500.00'),
    waterUnitPrice: new Prisma.Decimal('20000.00'),
    createdAt,
  };

  beforeEach(() => {
    prisma = {
      building: {
        create: jest.fn(),
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      user: {
        findUnique: jest.fn(),
      },
      buildingManager: {
        findUnique: jest.fn(),
        create: jest.fn(),
        delete: jest.fn(),
      },
      room: {
        count: jest.fn(),
      },
    };
    auditLogger = {
      log: jest.fn(),
    };

    service = new BuildingsService(
      prisma as unknown as PrismaService,
      auditLogger as unknown as AuditLoggerService,
    );
  });

  describe('create', () => {
    it('should allow OWNER to create a building and emit SUCCESS audit log', async () => {
      prisma.building.create.mockResolvedValue(sampleBuilding);

      const result = await service.create(
        {
          name: '  Building A  ',
          address: '  123 Le Loi  ',
          electricityUnitPrice: 3500,
          waterUnitPrice: 20000,
        },
        ownerActor,
        'req-1',
      );

      expect(prisma.building.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            name: 'Building A',
            address: '123 Le Loi',
            ownerId: ownerActor.id,
            electricityUnitPrice: 3500,
            waterUnitPrice: 20000,
          },
        }),
      );
      expect(result).toEqual(sampleBuilding);
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'buildings.create',
        resource: `buildings/${sampleBuilding.id}`,
        requestId: 'req-1',
        status: 'SUCCESS',
        metadata: {
          name: 'Building A',
          electricityUnitPrice: '3500',
          waterUnitPrice: '20000',
        },
      });
    });

    it('should deny MANAGER from creating a building', async () => {
      await expect(
        service.create(
          {
            name: 'Building B',
            address: '456 Hai Ba Trung',
            electricityUnitPrice: 3500,
            waterUnitPrice: 20000,
          },
          managerActor,
          'req-2',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prisma.building.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: managerActor.id,
          action: 'buildings.create',
          status: 'DENIED',
        }),
      );
    });
  });

  describe('findAll', () => {
    it('should scope buildings to ownerId for OWNER', async () => {
      prisma.building.findMany.mockResolvedValue([sampleBuilding]);

      const result = await service.findAll(ownerActor);

      expect(prisma.building.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { ownerId: ownerActor.id },
        }),
      );
      expect(result).toEqual([sampleBuilding]);
    });

    it('should scope buildings to building_managers assignment for MANAGER', async () => {
      prisma.building.findMany.mockResolvedValue([sampleBuilding]);

      const result = await service.findAll(managerActor);

      expect(prisma.building.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            managers: {
              some: {
                managerId: managerActor.id,
              },
            },
          },
        }),
      );
      expect(result).toEqual([sampleBuilding]);
    });

    it('should forbid TENANT from listing buildings', async () => {
      await expect(service.findAll(tenantActor)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(prisma.building.findMany).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('should return building with safe managers list for owning OWNER', async () => {
      prisma.building.findUnique.mockResolvedValue({
        ...sampleBuilding,
        managers: [{ manager: managerActor }],
      });

      const result = await service.findOne(
        sampleBuilding.id,
        ownerActor,
        'req-3',
      );

      expect(result.managers).toEqual([managerActor]);
      expect('passwordHash' in result.managers[0]).toBe(false);
    });

    it('should allow assigned MANAGER to view building', async () => {
      prisma.building.findUnique.mockResolvedValue({
        ...sampleBuilding,
        managers: [{ manager: managerActor }],
      });

      const result = await service.findOne(
        sampleBuilding.id,
        managerActor,
        'req-4',
      );

      expect(result.id).toBe(sampleBuilding.id);
    });

    it('should throw ForbiddenException for unassigned MANAGER', async () => {
      prisma.building.findUnique.mockResolvedValue({
        ...sampleBuilding,
        managers: [],
      });

      await expect(
        service.findOne(sampleBuilding.id, managerActor, 'req-5'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should throw ForbiddenException for non-owning OWNER', async () => {
      prisma.building.findUnique.mockResolvedValue({
        ...sampleBuilding,
        managers: [],
      });

      await expect(
        service.findOne(sampleBuilding.id, otherOwnerActor, 'req-6'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should throw NotFoundException when building does not exist', async () => {
      prisma.building.findUnique.mockResolvedValue(null);

      await expect(
        service.findOne('missing-id', ownerActor, 'req-7'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('update', () => {
    it('should allow owning OWNER to update building and unit prices', async () => {
      const updated = {
        ...sampleBuilding,
        electricityUnitPrice: new Prisma.Decimal('4000.00'),
      };
      prisma.building.findUnique.mockResolvedValue({
        id: sampleBuilding.id,
        ownerId: ownerActor.id,
      });
      prisma.building.update.mockResolvedValue(updated);

      const result = await service.update(
        sampleBuilding.id,
        { electricityUnitPrice: 4000 },
        ownerActor,
        'req-8',
      );

      expect(prisma.building.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: sampleBuilding.id },
          data: { electricityUnitPrice: 4000 },
        }),
      );
      expect(result).toEqual(updated);
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ownerActor.id,
          action: 'buildings.update',
          resource: `buildings/${sampleBuilding.id}`,
          status: 'SUCCESS',
        }),
      );
    });

    it('should throw ForbiddenException when non-owning OWNER tries to update', async () => {
      prisma.building.findUnique.mockResolvedValue({
        id: sampleBuilding.id,
        ownerId: ownerActor.id,
      });

      await expect(
        service.update(
          sampleBuilding.id,
          { name: 'Hijacked' },
          otherOwnerActor,
          'req-9',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.building.update).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException when MANAGER tries to update', async () => {
      await expect(
        service.update(
          sampleBuilding.id,
          { name: 'Denied' },
          managerActor,
          'req-10',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.building.update).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('should allow owning OWNER to delete empty building and emit SUCCESS audit log', async () => {
      prisma.building.findUnique.mockResolvedValue({
        id: sampleBuilding.id,
        ownerId: ownerActor.id,
      });
      prisma.room.count.mockResolvedValue(0);
      prisma.building.delete.mockResolvedValue(sampleBuilding);

      const result = await service.remove(
        sampleBuilding.id,
        ownerActor,
        'req-11',
      );

      expect(prisma.room.count).toHaveBeenCalledWith({
        where: { buildingId: sampleBuilding.id },
      });
      expect(result).toEqual({ id: sampleBuilding.id, deleted: true });
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'buildings.delete',
        resource: `buildings/${sampleBuilding.id}`,
        requestId: 'req-11',
        status: 'SUCCESS',
      });
    });

    it('should throw ConflictException and log FAILURE when building still has rooms', async () => {
      prisma.building.findUnique.mockResolvedValue({
        id: sampleBuilding.id,
        ownerId: ownerActor.id,
      });
      prisma.room.count.mockResolvedValue(3);

      await expect(
        service.remove(sampleBuilding.id, ownerActor, 'req-11b'),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.building.delete).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'buildings.delete',
        resource: `buildings/${sampleBuilding.id}`,
        requestId: 'req-11b',
        status: 'FAILURE',
        metadata: { roomCount: 3, reason: 'building_has_rooms' },
      });
    });

    it('should throw ForbiddenException when MANAGER tries to delete building', async () => {
      await expect(
        service.remove(sampleBuilding.id, managerActor, 'req-12'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.building.delete).not.toHaveBeenCalled();
    });

    it('should throw ConflictException on Prisma P2003 foreign key constraint', async () => {
      prisma.building.findUnique.mockResolvedValue({
        id: sampleBuilding.id,
        ownerId: ownerActor.id,
      });
      prisma.room.count.mockResolvedValue(0);
      prisma.building.delete.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('FK constraint', {
          code: 'P2003',
          clientVersion: '6.19.3',
        }),
      );

      await expect(
        service.remove(sampleBuilding.id, ownerActor, 'req-13'),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('assignManager', () => {
    it('should assign an active MANAGER to owned building', async () => {
      prisma.building.findUnique.mockResolvedValue({
        id: sampleBuilding.id,
        ownerId: ownerActor.id,
      });
      prisma.user.findUnique.mockResolvedValue(managerActor);
      prisma.buildingManager.findUnique.mockResolvedValue(null);
      prisma.buildingManager.create.mockResolvedValue({
        buildingId: sampleBuilding.id,
        managerId: managerActor.id,
      });

      const result = await service.assignManager(
        sampleBuilding.id,
        { managerId: managerActor.id },
        ownerActor,
        'req-14',
      );

      expect(result).toEqual({
        buildingId: sampleBuilding.id,
        managerId: managerActor.id,
        manager: managerActor,
      });
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ownerActor.id,
          action: 'buildings.assign_manager',
          resource: `buildings/${sampleBuilding.id}/managers/${managerActor.id}`,
          status: 'SUCCESS',
        }),
      );
    });

    it('should throw NotFoundException if manager user does not exist', async () => {
      prisma.building.findUnique.mockResolvedValue({
        id: sampleBuilding.id,
        ownerId: ownerActor.id,
      });
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.assignManager(
          sampleBuilding.id,
          { managerId: 'missing-manager' },
          ownerActor,
          'req-15',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('should throw BadRequestException if user is not MANAGER', async () => {
      prisma.building.findUnique.mockResolvedValue({
        id: sampleBuilding.id,
        ownerId: ownerActor.id,
      });
      prisma.user.findUnique.mockResolvedValue(tenantActor);

      await expect(
        service.assignManager(
          sampleBuilding.id,
          { managerId: tenantActor.id },
          ownerActor,
          'req-16',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('should throw BadRequestException if manager is inactive', async () => {
      prisma.building.findUnique.mockResolvedValue({
        id: sampleBuilding.id,
        ownerId: ownerActor.id,
      });
      prisma.user.findUnique.mockResolvedValue({
        ...managerActor,
        isActive: false,
      });

      await expect(
        service.assignManager(
          sampleBuilding.id,
          { managerId: managerActor.id },
          ownerActor,
          'req-17',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('should throw ConflictException if manager is already assigned', async () => {
      prisma.building.findUnique.mockResolvedValue({
        id: sampleBuilding.id,
        ownerId: ownerActor.id,
      });
      prisma.user.findUnique.mockResolvedValue(managerActor);
      prisma.buildingManager.findUnique.mockResolvedValue({
        buildingId: sampleBuilding.id,
      });

      await expect(
        service.assignManager(
          sampleBuilding.id,
          { managerId: managerActor.id },
          ownerActor,
          'req-18',
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('should throw ConflictException on Prisma P2002 race condition', async () => {
      prisma.building.findUnique.mockResolvedValue({
        id: sampleBuilding.id,
        ownerId: ownerActor.id,
      });
      prisma.user.findUnique.mockResolvedValue(managerActor);
      prisma.buildingManager.findUnique.mockResolvedValue(null);
      prisma.buildingManager.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: '6.19.3',
        }),
      );

      await expect(
        service.assignManager(
          sampleBuilding.id,
          { managerId: managerActor.id },
          ownerActor,
          'req-19',
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('unassignManager', () => {
    it('should remove an existing manager assignment and log SUCCESS', async () => {
      prisma.building.findUnique.mockResolvedValue({
        id: sampleBuilding.id,
        ownerId: ownerActor.id,
      });
      prisma.buildingManager.findUnique.mockResolvedValue({
        buildingId: sampleBuilding.id,
      });
      prisma.buildingManager.delete.mockResolvedValue({
        buildingId: sampleBuilding.id,
        managerId: managerActor.id,
      });

      const result = await service.unassignManager(
        sampleBuilding.id,
        managerActor.id,
        ownerActor,
        'req-20',
      );

      expect(result).toEqual({
        buildingId: sampleBuilding.id,
        managerId: managerActor.id,
        deleted: true,
      });
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ownerActor.id,
          action: 'buildings.unassign_manager',
          resource: `buildings/${sampleBuilding.id}/managers/${managerActor.id}`,
          status: 'SUCCESS',
        }),
      );
    });

    it('should throw NotFoundException when manager assignment does not exist', async () => {
      prisma.building.findUnique.mockResolvedValue({
        id: sampleBuilding.id,
        ownerId: ownerActor.id,
      });
      prisma.buildingManager.findUnique.mockResolvedValue(null);

      await expect(
        service.unassignManager(
          sampleBuilding.id,
          managerActor.id,
          ownerActor,
          'req-21',
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('listManagers', () => {
    it('should return managers without passwordHash for assigned MANAGER', async () => {
      prisma.building.findUnique.mockResolvedValue({
        id: sampleBuilding.id,
        ownerId: ownerActor.id,
        managers: [{ manager: managerActor }],
      });

      const result = await service.listManagers(
        sampleBuilding.id,
        managerActor,
        'req-22',
      );

      expect(result).toEqual([managerActor]);
      expect('passwordHash' in result[0]).toBe(false);
    });

    it('should forbid unassigned MANAGER from listing managers', async () => {
      prisma.building.findUnique.mockResolvedValue({
        id: sampleBuilding.id,
        ownerId: ownerActor.id,
        managers: [],
      });

      await expect(
        service.listManagers(sampleBuilding.id, managerActor, 'req-23'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});
