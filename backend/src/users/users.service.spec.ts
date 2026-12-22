import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from './users.service';

jest.mock('bcrypt', () => ({
  hash: jest.fn(),
}));

const mockedBcryptHash = bcrypt.hash as jest.MockedFunction<
  (data: string | Buffer, saltOrRounds: string | number) => Promise<string>
>;

describe('UsersService', () => {
  let service: UsersService;
  let prisma: {
    user: {
      findMany: jest.Mock;
      findUnique: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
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

  const otherOwner: AuthenticatedUser = {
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

  const tenantUser: AuthenticatedUser = {
    id: 'tenant-1',
    email: 'tenant@example.com',
    fullName: 'Tenant One',
    phone: '0909876543',
    telegramChatId: '123456789',
    role: UserRole.TENANT,
    isActive: true,
    createdAt,
  };

  const ownBuildingRef = {
    ownerId: ownerActor.id,
    managers: [{ managerId: managerActor.id }],
  };

  const otherBuildingRef = {
    ownerId: otherOwner.id,
    managers: [{ managerId: 'manager-2' }],
  };

  const withScope = <T extends object>(
    user: T,
    managedBuildings: Array<{ building: { ownerId: string } }> = [],
    tenantContracts: Array<{
      room: {
        building: {
          ownerId: string;
          managers: Array<{ managerId: string }>;
        };
      };
    }> = [],
  ) => ({
    ...user,
    managedBuildings,
    tenantContracts,
  });

  beforeEach(() => {
    prisma = {
      user: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
    };
    auditLogger = {
      log: jest.fn(),
    };

    service = new UsersService(
      prisma as unknown as PrismaService,
      auditLogger as unknown as AuditLoggerService,
    );

    jest.clearAllMocks();
  });

  describe('findAll', () => {
    it('should return MANAGER, TENANT, and self for OWNER', async () => {
      prisma.user.findMany.mockResolvedValue([
        ownerActor,
        managerActor,
        tenantUser,
      ]);

      const result = await service.findAll(ownerActor);

      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            OR: [
              { role: { in: [UserRole.MANAGER, UserRole.TENANT] } },
              { id: ownerActor.id },
            ],
          },
        }),
      );
      expect(result).toHaveLength(3);
    });

    it('should return only TENANT users for MANAGER', async () => {
      prisma.user.findMany.mockResolvedValue([tenantUser]);

      const result = await service.findAll(managerActor);

      expect(prisma.user.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { role: UserRole.TENANT },
        }),
      );
      expect(result).toEqual([tenantUser]);
    });

    it('should forbid TENANT from listing users', async () => {
      await expect(service.findAll(tenantUser)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(prisma.user.findMany).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('should allow MANAGER to view TENANT without contracts', async () => {
      prisma.user.findUnique.mockResolvedValue(withScope(tenantUser));

      const result = await service.findOne(tenantUser.id, managerActor, 'req-1');

      expect(result).toEqual(tenantUser);
      expect('tenantContracts' in result).toBe(false);
      expect('managedBuildings' in result).toBe(false);
      expect('passwordHash' in result).toBe(false);
    });

    it('should allow MANAGER to view TENANT with contracts only in managed buildings', async () => {
      prisma.user.findUnique.mockResolvedValue(
        withScope(tenantUser, [], [{ room: { building: ownBuildingRef } }]),
      );

      const result = await service.findOne(tenantUser.id, managerActor, 'req-1b');

      expect(result).toEqual(tenantUser);
    });

    it('should forbid MANAGER from viewing TENANT with contract in unmanaged building', async () => {
      prisma.user.findUnique.mockResolvedValue(
        withScope(tenantUser, [], [{ room: { building: otherBuildingRef } }]),
      );

      await expect(
        service.findOne(tenantUser.id, managerActor, 'req-1c'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should forbid MANAGER from viewing TENANT with mixed managed and unmanaged contracts', async () => {
      prisma.user.findUnique.mockResolvedValue(
        withScope(
          tenantUser,
          [],
          [
            { room: { building: ownBuildingRef } },
            { room: { building: otherBuildingRef } },
          ],
        ),
      );

      await expect(
        service.findOne(tenantUser.id, managerActor, 'req-1d'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should forbid MANAGER from viewing OWNER', async () => {
      prisma.user.findUnique.mockResolvedValue(withScope(ownerActor));

      await expect(
        service.findOne(ownerActor.id, managerActor, 'req-2'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should forbid MANAGER from viewing another MANAGER', async () => {
      prisma.user.findUnique.mockResolvedValue(
        withScope({
          ...managerActor,
          id: 'manager-2',
        }),
      );

      await expect(
        service.findOne('manager-2', managerActor, 'req-3'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should forbid OWNER from viewing another OWNER', async () => {
      prisma.user.findUnique.mockResolvedValue(withScope(otherOwner));

      await expect(
        service.findOne(otherOwner.id, ownerActor, 'req-4'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should throw NotFoundException when user does not exist', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.findOne('missing-id', ownerActor, 'req-5'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('create', () => {
    it('should allow OWNER to create a MANAGER with hashed password and audit log', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      mockedBcryptHash.mockResolvedValue('hashed-pw');
      prisma.user.create.mockResolvedValue(managerActor);

      const result = await service.create(
        {
          email: 'Manager@example.com',
          password: 'Password123!',
          fullName: 'Manager One',
          role: UserRole.MANAGER,
          phone: '0901234567',
        },
        ownerActor,
        'req-6',
      );

      expect(mockedBcryptHash).toHaveBeenCalledWith('Password123!', 10);
      expect(result).toEqual(managerActor);
      expect('passwordHash' in result).toBe(false);
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: ownerActor.id,
          action: 'users.create',
          resource: `users/${managerActor.id}`,
          status: 'SUCCESS',
        }),
      );
    });

    it('should allow MANAGER to create a TENANT', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      mockedBcryptHash.mockResolvedValue('hashed-pw');
      prisma.user.create.mockResolvedValue(tenantUser);

      const result = await service.create(
        {
          email: 'tenant@example.com',
          password: 'Password123!',
          fullName: 'Tenant One',
          role: UserRole.TENANT,
        },
        managerActor,
        'req-7',
      );

      expect(result).toEqual(tenantUser);
    });

    it('should forbid creating OWNER account even by OWNER', async () => {
      await expect(
        service.create(
          {
            email: 'newowner@example.com',
            password: 'Password123!',
            fullName: 'New Owner',
            role: UserRole.OWNER,
          },
          ownerActor,
          'req-8',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('should forbid MANAGER from creating a MANAGER', async () => {
      await expect(
        service.create(
          {
            email: 'mgr2@example.com',
            password: 'Password123!',
            fullName: 'Manager Two',
            role: UserRole.MANAGER,
          },
          managerActor,
          'req-9',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('should throw ConflictException when email already exists', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'existing-id' });

      await expect(
        service.create(
          {
            email: 'dup@example.com',
            password: 'Password123!',
            fullName: 'Dup User',
            role: UserRole.TENANT,
          },
          ownerActor,
          'req-10',
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('should throw ConflictException on Prisma P2002 race condition', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      mockedBcryptHash.mockResolvedValue('hashed-pw');
      prisma.user.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: '6.19.3',
        }),
      );

      await expect(
        service.create(
          {
            email: 'race@example.com',
            password: 'Password123!',
            fullName: 'Race User',
            role: UserRole.TENANT,
          },
          ownerActor,
          'req-11',
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('update', () => {
    it('should allow OWNER to update telegramChatId and password without logging password', async () => {
      const updated = {
        ...tenantUser,
        telegramChatId: '999888777',
      };
      prisma.user.findUnique.mockResolvedValue(
        withScope(
          {
            id: tenantUser.id,
            role: UserRole.TENANT,
            isActive: true,
          },
          [],
          [{ room: { building: ownBuildingRef } }],
        ),
      );
      mockedBcryptHash.mockResolvedValue('new-hash');
      prisma.user.update.mockResolvedValue(updated);

      const result = await service.update(
        tenantUser.id,
        {
          telegramChatId: ' 999888777 ',
          password: 'NewPassword123!',
        },
        ownerActor,
        'req-12',
      );

      expect(mockedBcryptHash).toHaveBeenCalledWith('NewPassword123!', 10);
      expect(result).toEqual(updated);
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'users.update',
        resource: `users/${tenantUser.id}`,
        requestId: 'req-12',
        status: 'SUCCESS',
        metadata: {
          actorRole: UserRole.OWNER,
          targetRole: UserRole.TENANT,
          updatedFields: ['telegramChatId', 'password'],
        },
      });
    });

    it('should forbid OWNER from updating another OWNER', async () => {
      prisma.user.findUnique.mockResolvedValue(
        withScope({
          id: otherOwner.id,
          role: UserRole.OWNER,
          isActive: true,
        }),
      );

      await expect(
        service.update(otherOwner.id, { fullName: 'Nope' }, ownerActor, 'req-13'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should forbid OWNER from updating MANAGER attached exclusively to another OWNER', async () => {
      prisma.user.findUnique.mockResolvedValue(
        withScope(
          {
            id: 'manager-2',
            role: UserRole.MANAGER,
            isActive: true,
          },
          [{ building: { ownerId: otherOwner.id } }],
        ),
      );

      await expect(
        service.update('manager-2', { fullName: 'Nope' }, ownerActor, 'req-13b'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('should allow OWNER to update MANAGER shared between own and another OWNER building', async () => {
      const updated = { ...managerActor, fullName: 'Shared Manager' };
      prisma.user.findUnique.mockResolvedValue(
        withScope(
          {
            id: managerActor.id,
            role: UserRole.MANAGER,
            isActive: true,
          },
          [
            { building: { ownerId: ownerActor.id } },
            { building: { ownerId: otherOwner.id } },
          ],
        ),
      );
      prisma.user.update.mockResolvedValue(updated);

      const result = await service.update(
        managerActor.id,
        { fullName: 'Shared Manager' },
        ownerActor,
        'req-13c',
      );

      expect(result).toEqual(updated);
    });

    it('should forbid OWNER from updating TENANT attached exclusively to another OWNER', async () => {
      prisma.user.findUnique.mockResolvedValue(
        withScope(
          {
            id: tenantUser.id,
            role: UserRole.TENANT,
            isActive: true,
          },
          [],
          [{ room: { building: otherBuildingRef } }],
        ),
      );

      await expect(
        service.update(tenantUser.id, { phone: '0911111111' }, ownerActor, 'req-13d'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('should forbid OWNER from deactivating self', async () => {
      prisma.user.findUnique.mockResolvedValue(
        withScope({
          id: ownerActor.id,
          role: UserRole.OWNER,
          isActive: true,
        }),
      );

      await expect(
        service.update(ownerActor.id, { isActive: false }, ownerActor, 'req-14'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should forbid MANAGER from updating OWNER or MANAGER', async () => {
      prisma.user.findUnique.mockResolvedValue(
        withScope({
          id: ownerActor.id,
          role: UserRole.OWNER,
          isActive: true,
        }),
      );

      await expect(
        service.update(ownerActor.id, { fullName: 'Nope' }, managerActor, 'req-15'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should allow MANAGER to update TENANT in managed building or without contracts', async () => {
      const updated = { ...tenantUser, phone: '0911111111' };
      prisma.user.findUnique.mockResolvedValueOnce(
        withScope(
          {
            id: tenantUser.id,
            role: UserRole.TENANT,
            isActive: true,
          },
          [],
          [{ room: { building: ownBuildingRef } }],
        ),
      );
      prisma.user.update.mockResolvedValue(updated);

      await expect(
        service.update(
          tenantUser.id,
          { phone: '0911111111' },
          managerActor,
          'req-16',
        ),
      ).resolves.toEqual(updated);

      prisma.user.findUnique.mockResolvedValueOnce(
        withScope({
          id: tenantUser.id,
          role: UserRole.TENANT,
          isActive: true,
        }),
      );
      await expect(
        service.update(
          tenantUser.id,
          { phone: '0911111111' },
          managerActor,
          'req-16b',
        ),
      ).resolves.toEqual(updated);
    });

    it('should forbid MANAGER from updating or changing password of TENANT in unmanaged building', async () => {
      prisma.user.findUnique.mockResolvedValue(
        withScope(
          {
            id: tenantUser.id,
            role: UserRole.TENANT,
            isActive: true,
          },
          [],
          [{ room: { building: otherBuildingRef } }],
        ),
      );

      await expect(
        service.update(
          tenantUser.id,
          { password: 'NewPassword123!' },
          managerActor,
          'req-16c',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockedBcryptHash).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('should allow OWNER to deactivate a MANAGER', async () => {
      const deactivated = { ...managerActor, isActive: false };
      prisma.user.findUnique.mockResolvedValue(
        withScope(
          {
            id: managerActor.id,
            role: UserRole.MANAGER,
            isActive: true,
          },
          [{ building: { ownerId: ownerActor.id } }],
        ),
      );
      prisma.user.update.mockResolvedValue(deactivated);

      const result = await service.remove(managerActor.id, ownerActor, 'req-17');

      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: managerActor.id },
          data: { isActive: false },
        }),
      );
      expect(result.isActive).toBe(false);
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'users.delete',
        resource: `users/${managerActor.id}`,
        requestId: 'req-17',
        status: 'SUCCESS',
        metadata: {
          actorRole: UserRole.OWNER,
          targetRole: UserRole.MANAGER,
          mode: 'deactivate',
        },
      });
    });

    it('should forbid OWNER from deleting MANAGER or TENANT attached exclusively to another OWNER', async () => {
      prisma.user.findUnique.mockResolvedValueOnce(
        withScope(
          {
            id: 'manager-2',
            role: UserRole.MANAGER,
            isActive: true,
          },
          [{ building: { ownerId: otherOwner.id } }],
        ),
      );
      await expect(
        service.remove('manager-2', ownerActor, 'req-17b'),
      ).rejects.toBeInstanceOf(ForbiddenException);

      prisma.user.findUnique.mockResolvedValueOnce(
        withScope(
          {
            id: tenantUser.id,
            role: UserRole.TENANT,
            isActive: true,
          },
          [],
          [{ room: { building: otherBuildingRef } }],
        ),
      );
      await expect(
        service.remove(tenantUser.id, ownerActor, 'req-17c'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('should forbid OWNER from deleting self', async () => {
      prisma.user.findUnique.mockResolvedValue(
        withScope({
          id: ownerActor.id,
          role: UserRole.OWNER,
          isActive: true,
        }),
      );

      await expect(
        service.remove(ownerActor.id, ownerActor, 'req-18'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('should forbid OWNER from deleting another OWNER', async () => {
      prisma.user.findUnique.mockResolvedValue(
        withScope({
          id: otherOwner.id,
          role: UserRole.OWNER,
          isActive: true,
        }),
      );

      await expect(
        service.remove(otherOwner.id, ownerActor, 'req-19'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should forbid MANAGER from deleting OWNER', async () => {
      prisma.user.findUnique.mockResolvedValue(
        withScope({
          id: ownerActor.id,
          role: UserRole.OWNER,
          isActive: true,
        }),
      );

      await expect(
        service.remove(ownerActor.id, managerActor, 'req-20'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should forbid MANAGER from deleting another MANAGER', async () => {
      prisma.user.findUnique.mockResolvedValue(
        withScope({
          id: 'manager-2',
          role: UserRole.MANAGER,
          isActive: true,
        }),
      );

      await expect(
        service.remove('manager-2', managerActor, 'req-21'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('should allow MANAGER to deactivate a TENANT in managed building or without contracts', async () => {
      const deactivated = { ...tenantUser, isActive: false };
      prisma.user.findUnique.mockResolvedValueOnce(
        withScope(
          {
            id: tenantUser.id,
            role: UserRole.TENANT,
            isActive: true,
          },
          [],
          [{ room: { building: ownBuildingRef } }],
        ),
      );
      prisma.user.update.mockResolvedValue(deactivated);

      const result = await service.remove(tenantUser.id, managerActor, 'req-22');
      expect(result.isActive).toBe(false);

      prisma.user.findUnique.mockResolvedValueOnce(
        withScope({
          id: tenantUser.id,
          role: UserRole.TENANT,
          isActive: true,
        }),
      );
      await expect(
        service.remove(tenantUser.id, managerActor, 'req-22b'),
      ).resolves.toMatchObject({ isActive: false });
    });

    it('should forbid MANAGER from deleting TENANT with contracts outside managed buildings', async () => {
      prisma.user.findUnique.mockResolvedValue(
        withScope(
          {
            id: tenantUser.id,
            role: UserRole.TENANT,
            isActive: true,
          },
          [],
          [{ room: { building: otherBuildingRef } }],
        ),
      );

      await expect(
        service.remove(tenantUser.id, managerActor, 'req-23'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });
});
