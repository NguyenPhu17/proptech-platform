import {
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';

jest.mock('bcrypt', () => ({
  compare: jest.fn(),
  hash: jest.fn(),
}));

const mockedBcryptCompare = bcrypt.compare as jest.MockedFunction<
  (data: string | Buffer, encrypted: string) => Promise<boolean>
>;
const mockedBcryptHash = bcrypt.hash as jest.MockedFunction<
  (data: string | Buffer, saltOrRounds: string | number) => Promise<string>
>;

describe('AuthService', () => {
  let service: AuthService;
  let prisma: {
    user: {
      findUnique: jest.Mock;
      create: jest.Mock;
    };
  };
  let jwtService: { signAsync: jest.Mock };
  let auditLogger: { log: jest.Mock };

  const createdAt = new Date('2026-01-01T00:00:00.000Z');

  const ownerActor: AuthenticatedUser = {
    id: 'owner-id-1',
    email: 'owner@example.com',
    fullName: 'System Owner',
    phone: null,
    telegramChatId: null,
    role: UserRole.OWNER,
    isActive: true,
    createdAt,
  };

  const managerActor: AuthenticatedUser = {
    id: 'manager-id-1',
    email: 'manager@example.com',
    fullName: 'Building Manager',
    phone: null,
    telegramChatId: null,
    role: UserRole.MANAGER,
    isActive: true,
    createdAt,
  };

  beforeEach(() => {
    prisma = {
      user: {
        findUnique: jest.fn(),
        create: jest.fn(),
      },
    };
    jwtService = {
      signAsync: jest.fn(),
    };
    auditLogger = {
      log: jest.fn(),
    };

    service = new AuthService(
      prisma as unknown as PrismaService,
      jwtService as unknown as JwtService,
      auditLogger as unknown as AuditLoggerService,
    );

    jest.clearAllMocks();
  });

  describe('login', () => {
    it('should return accessToken and safe user without passwordHash on valid credentials', async () => {
      prisma.user.findUnique.mockResolvedValue({
        ...ownerActor,
        passwordHash: 'hashed-secret',
      });
      mockedBcryptCompare.mockResolvedValue(true);
      jwtService.signAsync.mockResolvedValue('signed-jwt-token');

      const result = await service.login(
        { email: '  OWNER@example.com  ', password: 'ValidPassword123!' },
        'req-1',
      );

      expect(prisma.user.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { email: 'owner@example.com' },
        }),
      );
      expect(mockedBcryptCompare).toHaveBeenCalledWith(
        'ValidPassword123!',
        'hashed-secret',
      );
      expect(jwtService.signAsync).toHaveBeenCalledWith({
        sub: ownerActor.id,
        email: ownerActor.email,
        role: ownerActor.role,
      });
      expect(result).toEqual({
        accessToken: 'signed-jwt-token',
        user: ownerActor,
      });
      expect('passwordHash' in result.user).toBe(false);
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'auth.login',
        resource: 'auth',
        requestId: 'req-1',
        status: 'SUCCESS',
        metadata: { role: UserRole.OWNER },
      });
    });

    it('should throw UnauthorizedException and log FAILURE when user does not exist', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.login(
          { email: 'missing@example.com', password: 'Password123!' },
          'req-2',
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: null,
        action: 'auth.login',
        resource: 'auth',
        requestId: 'req-2',
        status: 'FAILURE',
        metadata: {
          email: 'missing@example.com',
          reason: 'invalid_credentials',
        },
      });
    });

    it('should throw UnauthorizedException and log FAILURE when password is wrong', async () => {
      prisma.user.findUnique.mockResolvedValue({
        ...ownerActor,
        passwordHash: 'hashed-secret',
      });
      mockedBcryptCompare.mockResolvedValue(false);

      await expect(
        service.login(
          { email: 'owner@example.com', password: 'WrongPassword!' },
          'req-3',
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(jwtService.signAsync).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'auth.login',
        resource: 'auth',
        requestId: 'req-3',
        status: 'FAILURE',
        metadata: {
          email: 'owner@example.com',
          reason: 'invalid_credentials',
        },
      });
    });

    it('should throw UnauthorizedException with invalid credentials when user is inactive and password is wrong', async () => {
      prisma.user.findUnique.mockResolvedValue({
        ...ownerActor,
        isActive: false,
        passwordHash: 'hashed-secret',
      });
      mockedBcryptCompare.mockResolvedValue(false);

      await expect(
        service.login(
          { email: 'owner@example.com', password: 'WrongPassword!' },
          'req-4a',
        ),
      ).rejects.toThrow('Invalid email or password');

      expect(mockedBcryptCompare).toHaveBeenCalledWith(
        'WrongPassword!',
        'hashed-secret',
      );
      expect(jwtService.signAsync).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'auth.login',
        resource: 'auth',
        requestId: 'req-4a',
        status: 'FAILURE',
        metadata: {
          email: 'owner@example.com',
          reason: 'invalid_credentials',
        },
      });
    });

    it('should throw UnauthorizedException and log FAILURE when user is inactive and password is valid', async () => {
      prisma.user.findUnique.mockResolvedValue({
        ...ownerActor,
        isActive: false,
        passwordHash: 'hashed-secret',
      });
      mockedBcryptCompare.mockResolvedValue(true);

      await expect(
        service.login(
          { email: 'owner@example.com', password: 'ValidPassword123!' },
          'req-4',
        ),
      ).rejects.toThrow('Account is inactive');

      expect(mockedBcryptCompare).toHaveBeenCalledWith(
        'ValidPassword123!',
        'hashed-secret',
      );
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'auth.login',
        resource: 'auth',
        requestId: 'req-4',
        status: 'FAILURE',
        metadata: {
          email: 'owner@example.com',
          reason: 'user_inactive',
        },
      });
    });
  });

  describe('register', () => {
    it('should allow OWNER to create a MANAGER account and log SUCCESS', async () => {
      const createdManager: AuthenticatedUser = {
        id: 'new-manager-id',
        email: 'new-manager@example.com',
        fullName: 'New Manager',
        phone: '0901234567',
        telegramChatId: null,
        role: UserRole.MANAGER,
        isActive: true,
        createdAt,
      };
      prisma.user.findUnique.mockResolvedValue(null);
      mockedBcryptHash.mockResolvedValue('bcrypt-hash');
      prisma.user.create.mockResolvedValue(createdManager);

      const result = await service.register(
        {
          email: 'New-Manager@example.com',
          password: 'Password123!',
          fullName: 'New Manager',
          role: UserRole.MANAGER,
          phone: '0901234567',
        },
        ownerActor,
        'req-10',
      );

      expect(mockedBcryptHash).toHaveBeenCalledWith('Password123!', 10);
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            email: 'new-manager@example.com',
            passwordHash: 'bcrypt-hash',
            role: UserRole.MANAGER,
          }),
        }),
      );
      expect(result).toEqual(createdManager);
      expect('passwordHash' in result).toBe(false);
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'auth.register',
        resource: 'users/new-manager-id',
        requestId: 'req-10',
        status: 'SUCCESS',
        metadata: {
          actorRole: UserRole.OWNER,
          targetRole: UserRole.MANAGER,
        },
      });
    });

    it('should allow OWNER to create a TENANT account and log SUCCESS', async () => {
      const createdTenant: AuthenticatedUser = {
        id: 'new-tenant-id',
        email: 'new-tenant@example.com',
        fullName: 'New Tenant',
        phone: null,
        telegramChatId: '123456',
        role: UserRole.TENANT,
        isActive: true,
        createdAt,
      };
      prisma.user.findUnique.mockResolvedValue(null);
      mockedBcryptHash.mockResolvedValue('bcrypt-hash');
      prisma.user.create.mockResolvedValue(createdTenant);

      const result = await service.register(
        {
          email: 'new-tenant@example.com',
          password: 'Password123!',
          fullName: 'New Tenant',
          role: UserRole.TENANT,
          telegramChatId: '123456',
        },
        ownerActor,
        'req-11',
      );

      expect(result).toEqual(createdTenant);
      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            phone: null,
            telegramChatId: '123456',
          }),
        }),
      );
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'auth.register',
        resource: 'users/new-tenant-id',
        requestId: 'req-11',
        status: 'SUCCESS',
        metadata: {
          actorRole: UserRole.OWNER,
          targetRole: UserRole.TENANT,
        },
      });
    });

    it('should allow MANAGER to create a TENANT account and log SUCCESS', async () => {
      const createdTenant: AuthenticatedUser = {
        id: 'tenant-by-manager',
        email: 'tenant2@example.com',
        fullName: 'Tenant Two',
        phone: null,
        telegramChatId: null,
        role: UserRole.TENANT,
        isActive: true,
        createdAt,
      };
      prisma.user.findUnique.mockResolvedValue(null);
      mockedBcryptHash.mockResolvedValue('bcrypt-hash');
      prisma.user.create.mockResolvedValue(createdTenant);

      const result = await service.register(
        {
          email: 'tenant2@example.com',
          password: 'Password123!',
          fullName: 'Tenant Two',
          role: UserRole.TENANT,
        },
        managerActor,
        'req-12',
      );

      expect(result).toEqual(createdTenant);
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: managerActor.id,
        action: 'auth.register',
        resource: 'users/tenant-by-manager',
        requestId: 'req-12',
        status: 'SUCCESS',
        metadata: {
          actorRole: UserRole.MANAGER,
          targetRole: UserRole.TENANT,
        },
      });
    });

    it('should forbid MANAGER from creating a MANAGER account and log DENIED', async () => {
      await expect(
        service.register(
          {
            email: 'mgr2@example.com',
            password: 'Password123!',
            fullName: 'Manager Two',
            role: UserRole.MANAGER,
          },
          managerActor,
          'req-13',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: managerActor.id,
        action: 'auth.register',
        resource: 'users',
        requestId: 'req-13',
        status: 'DENIED',
        metadata: {
          actorRole: UserRole.MANAGER,
          targetRole: UserRole.MANAGER,
          reason: 'manager_can_only_create_tenant',
        },
      });
    });

    it('should forbid creating an OWNER account even by OWNER and log DENIED', async () => {
      await expect(
        service.register(
          {
            email: 'owner2@example.com',
            password: 'Password123!',
            fullName: 'Owner Two',
            role: UserRole.OWNER,
          },
          ownerActor,
          'req-14',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'auth.register',
        resource: 'users',
        requestId: 'req-14',
        status: 'DENIED',
        metadata: {
          actorRole: UserRole.OWNER,
          targetRole: UserRole.OWNER,
          reason: 'cannot_create_owner',
        },
      });
    });

    it('should forbid MANAGER from creating an OWNER account and log DENIED', async () => {
      await expect(
        service.register(
          {
            email: 'owner3@example.com',
            password: 'Password123!',
            fullName: 'Owner Three',
            role: UserRole.OWNER,
          },
          managerActor,
          'req-15',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: managerActor.id,
        action: 'auth.register',
        resource: 'users',
        requestId: 'req-15',
        status: 'DENIED',
        metadata: {
          actorRole: UserRole.MANAGER,
          targetRole: UserRole.OWNER,
          reason: 'cannot_create_owner',
        },
      });
    });

    it('should throw ConflictException and log FAILURE when email already exists', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'existing-id' });

      await expect(
        service.register(
          {
            email: 'dup@example.com',
            password: 'Password123!',
            fullName: 'Duplicate User',
            role: UserRole.TENANT,
          },
          ownerActor,
          'req-16',
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'auth.register',
        resource: 'users',
        requestId: 'req-16',
        status: 'FAILURE',
        metadata: {
          email: 'dup@example.com',
          targetRole: UserRole.TENANT,
          reason: 'email_exists',
        },
      });
    });

    it('should throw ConflictException and log FAILURE on Prisma P2002 unique error', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      mockedBcryptHash.mockResolvedValue('bcrypt-hash');
      prisma.user.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: '6.19.3',
        }),
      );

      await expect(
        service.register(
          {
            email: 'race@example.com',
            password: 'Password123!',
            fullName: 'Race User',
            role: UserRole.TENANT,
          },
          ownerActor,
          'req-17',
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(auditLogger.log).toHaveBeenCalledWith({
        userId: ownerActor.id,
        action: 'auth.register',
        resource: 'users',
        requestId: 'req-17',
        status: 'FAILURE',
        metadata: {
          email: 'race@example.com',
          targetRole: UserRole.TENANT,
          reason: 'email_exists',
        },
      });
    });
    it('should normalize empty or whitespace phone and telegramChatId to null', async () => {
      const createdTenant: AuthenticatedUser = {
        id: 'normalized-tenant-id',
        email: 'normalized@example.com',
        fullName: 'Normalized Tenant',
        phone: null,
        telegramChatId: null,
        role: UserRole.TENANT,
        isActive: true,
        createdAt,
      };
      prisma.user.findUnique.mockResolvedValue(null);
      mockedBcryptHash.mockResolvedValue('bcrypt-hash');
      prisma.user.create.mockResolvedValue(createdTenant);

      await service.register(
        {
          email: 'normalized@example.com',
          password: 'Password123!',
          fullName: 'Normalized Tenant',
          role: UserRole.TENANT,
          phone: '   ',
          telegramChatId: '',
        },
        ownerActor,
        'req-18',
      );

      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            phone: null,
            telegramChatId: null,
          }),
        }),
      );
    });

    it('should trim non-empty phone and telegramChatId on register', async () => {
      const createdTenant: AuthenticatedUser = {
        id: 'trimmed-tenant-id',
        email: 'trimmed@example.com',
        fullName: 'Trimmed Tenant',
        phone: '0901234567',
        telegramChatId: '987654',
        role: UserRole.TENANT,
        isActive: true,
        createdAt,
      };
      prisma.user.findUnique.mockResolvedValue(null);
      mockedBcryptHash.mockResolvedValue('bcrypt-hash');
      prisma.user.create.mockResolvedValue(createdTenant);

      await service.register(
        {
          email: 'trimmed@example.com',
          password: 'Password123!',
          fullName: 'Trimmed Tenant',
          role: UserRole.TENANT,
          phone: '  0901234567  ',
          telegramChatId: '  987654  ',
        },
        ownerActor,
        'req-19',
      );

      expect(prisma.user.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            phone: '0901234567',
            telegramChatId: '987654',
          }),
        }),
      );
    });
  });
});
