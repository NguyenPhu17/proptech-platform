import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { SAFE_USER_SELECT } from '../auth/strategies/jwt.strategy';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';

const BCRYPT_SALT_ROUNDS = 10;

const TARGET_SCOPE_SELECT = {
  managedBuildings: {
    select: {
      building: {
        select: { ownerId: true },
      },
    },
  },
  tenantContracts: {
    select: {
      room: {
        select: {
          building: {
            select: {
              ownerId: true,
              managers: { select: { managerId: true } },
            },
          },
        },
      },
    },
  },
} as const;

const USER_WITH_SCOPE_SELECT = {
  ...SAFE_USER_SELECT,
  ...TARGET_SCOPE_SELECT,
} as const;

const TARGET_ACCESS_SELECT = {
  id: true,
  role: true,
  isActive: true,
  ...TARGET_SCOPE_SELECT,
} as const;

interface TargetScopeRecord {
  role: UserRole;
  managedBuildings: Array<{
    building: { ownerId: string };
  }>;
  tenantContracts: Array<{
    room: {
      building: {
        ownerId: string;
        managers: Array<{ managerId: string }>;
      };
    };
  }>;
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogger: AuditLoggerService,
  ) {}

  async findAll(actor: AuthenticatedUser): Promise<AuthenticatedUser[]> {
    if (actor.role === UserRole.OWNER) {
      return this.prisma.user.findMany({
        where: {
          OR: [
            { role: { in: [UserRole.MANAGER, UserRole.TENANT] } },
            { id: actor.id },
          ],
        },
        select: SAFE_USER_SELECT,
        orderBy: { createdAt: 'desc' },
      });
    }

    if (actor.role === UserRole.MANAGER) {
      return this.prisma.user.findMany({
        where: { role: UserRole.TENANT },
        select: SAFE_USER_SELECT,
        orderBy: { createdAt: 'desc' },
      });
    }

    throw new ForbiddenException('Insufficient permissions to list users');
  }

  async findOne(
    id: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<AuthenticatedUser> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: USER_WITH_SCOPE_SELECT,
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (actor.role === UserRole.MANAGER && user.role !== UserRole.TENANT) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.read',
        resource: `users/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: user.role,
          reason: 'manager_can_only_view_tenant',
        },
      });
      throw new ForbiddenException('MANAGER can only view TENANT accounts');
    }

    if (
      actor.role === UserRole.MANAGER &&
      !this.canManagerAccessTenant(user.tenantContracts, actor.id)
    ) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.read',
        resource: `users/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: user.role,
          reason: 'manager_tenant_out_of_scope',
        },
      });
      throw new ForbiddenException(
        'MANAGER cannot access a TENANT with contracts outside managed buildings',
      );
    }

    if (
      actor.role === UserRole.OWNER &&
      user.role === UserRole.OWNER &&
      user.id !== actor.id
    ) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.read',
        resource: `users/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: user.role,
          reason: 'cannot_access_other_owner',
        },
      });
      throw new ForbiddenException('Cannot access another OWNER account');
    }

    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      telegramChatId: user.telegramChatId,
      role: user.role,
      isActive: user.isActive,
      createdAt: user.createdAt,
    };
  }

  async create(
    dto: CreateUserDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<AuthenticatedUser> {
    const email = dto.email.trim().toLowerCase();

    if (dto.role === UserRole.OWNER) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.create',
        resource: 'users',
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: dto.role,
          reason: 'cannot_create_owner',
        },
      });
      throw new ForbiddenException('Creating OWNER accounts is not allowed');
    }

    if (actor.role === UserRole.MANAGER && dto.role !== UserRole.TENANT) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.create',
        resource: 'users',
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: dto.role,
          reason: 'manager_can_only_create_tenant',
        },
      });
      throw new ForbiddenException('MANAGER can only create TENANT accounts');
    }

    const existingUser = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });

    if (existingUser) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.create',
        resource: 'users',
        requestId,
        status: 'FAILURE',
        metadata: { email, targetRole: dto.role, reason: 'email_exists' },
      });
      throw new ConflictException('Email is already registered');
    }

    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_SALT_ROUNDS);

    try {
      const createdUser = await this.prisma.user.create({
        data: {
          email,
          passwordHash,
          fullName: dto.fullName.trim(),
          role: dto.role,
          phone: this.normalizeOptionalString(dto.phone) ?? null,
          telegramChatId:
            this.normalizeOptionalString(dto.telegramChatId) ?? null,
          isActive: true,
        },
        select: SAFE_USER_SELECT,
      });

      this.auditLogger.log({
        userId: actor.id,
        action: 'users.create',
        resource: `users/${createdUser.id}`,
        requestId,
        status: 'SUCCESS',
        metadata: {
          actorRole: actor.role,
          targetRole: createdUser.role,
        },
      });

      return createdUser;
    } catch (error: unknown) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        this.auditLogger.log({
          userId: actor.id,
          action: 'users.create',
          resource: 'users',
          requestId,
          status: 'FAILURE',
          metadata: { email, targetRole: dto.role, reason: 'email_exists' },
        });
        throw new ConflictException('Email is already registered');
      }
      throw error;
    }
  }

  async update(
    id: string,
    dto: UpdateUserDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<AuthenticatedUser> {
    const target = await this.prisma.user.findUnique({
      where: { id },
      select: TARGET_ACCESS_SELECT,
    });

    if (!target) {
      throw new NotFoundException('User not found');
    }

    if (actor.role === UserRole.MANAGER && target.role !== UserRole.TENANT) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.update',
        resource: `users/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: target.role,
          reason: 'manager_can_only_update_tenant',
        },
      });
      throw new ForbiddenException('MANAGER can only update TENANT accounts');
    }

    if (
      actor.role === UserRole.MANAGER &&
      !this.canManagerAccessTenant(target.tenantContracts, actor.id)
    ) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.update',
        resource: `users/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: target.role,
          reason: 'manager_tenant_out_of_scope',
        },
      });
      throw new ForbiddenException(
        'MANAGER cannot modify a TENANT with contracts outside managed buildings',
      );
    }

    if (
      actor.role === UserRole.OWNER &&
      target.role === UserRole.OWNER &&
      target.id !== actor.id
    ) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.update',
        resource: `users/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: target.role,
          reason: 'cannot_update_other_owner',
        },
      });
      throw new ForbiddenException('Cannot modify another OWNER account');
    }

    if (
      actor.role === UserRole.OWNER &&
      this.isExclusivelyAttachedToOtherOwner(target, actor.id)
    ) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.update',
        resource: `users/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: target.role,
          reason: 'user_belongs_to_other_owner',
        },
      });
      throw new ForbiddenException(
        'Cannot modify a user attached exclusively to another OWNER',
      );
    }

    if (target.id === actor.id && dto.isActive === false) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.update',
        resource: `users/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: target.role,
          reason: 'cannot_deactivate_self',
        },
      });
      throw new ForbiddenException('Cannot deactivate your own account');
    }

    const data: Prisma.UserUpdateInput = {};
    const updatedFields: string[] = [];

    if (dto.fullName !== undefined) {
      data.fullName = dto.fullName.trim();
      updatedFields.push('fullName');
    }
    if (dto.phone !== undefined) {
      data.phone = this.normalizeOptionalString(dto.phone);
      updatedFields.push('phone');
    }
    if (dto.telegramChatId !== undefined) {
      data.telegramChatId = this.normalizeOptionalString(dto.telegramChatId);
      updatedFields.push('telegramChatId');
    }
    if (dto.isActive !== undefined) {
      data.isActive = dto.isActive;
      updatedFields.push('isActive');
    }
    if (dto.password !== undefined) {
      data.passwordHash = await bcrypt.hash(dto.password, BCRYPT_SALT_ROUNDS);
      updatedFields.push('password');
    }

    const updatedUser = await this.prisma.user.update({
      where: { id },
      data,
      select: SAFE_USER_SELECT,
    });

    this.auditLogger.log({
      userId: actor.id,
      action: 'users.update',
      resource: `users/${id}`,
      requestId,
      status: 'SUCCESS',
      metadata: {
        actorRole: actor.role,
        targetRole: target.role,
        updatedFields,
      },
    });

    return updatedUser;
  }

  async remove(
    id: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<AuthenticatedUser> {
    const target = await this.prisma.user.findUnique({
      where: { id },
      select: TARGET_ACCESS_SELECT,
    });

    if (!target) {
      throw new NotFoundException('User not found');
    }

    if (target.id === actor.id) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.delete',
        resource: `users/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: target.role,
          reason: 'cannot_delete_self',
        },
      });
      throw new ForbiddenException('Cannot delete your own account');
    }

    if (target.role === UserRole.OWNER) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.delete',
        resource: `users/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: target.role,
          reason: 'cannot_delete_owner',
        },
      });
      throw new ForbiddenException('Cannot delete OWNER accounts');
    }

    if (actor.role === UserRole.MANAGER && target.role !== UserRole.TENANT) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.delete',
        resource: `users/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: target.role,
          reason: 'manager_can_only_delete_tenant',
        },
      });
      throw new ForbiddenException('MANAGER can only delete TENANT accounts');
    }

    if (
      actor.role === UserRole.MANAGER &&
      !this.canManagerAccessTenant(target.tenantContracts, actor.id)
    ) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.delete',
        resource: `users/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: target.role,
          reason: 'manager_tenant_out_of_scope',
        },
      });
      throw new ForbiddenException(
        'MANAGER cannot delete a TENANT with contracts outside managed buildings',
      );
    }

    if (
      actor.role === UserRole.OWNER &&
      this.isExclusivelyAttachedToOtherOwner(target, actor.id)
    ) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'users.delete',
        resource: `users/${id}`,
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: target.role,
          reason: 'user_belongs_to_other_owner',
        },
      });
      throw new ForbiddenException(
        'Cannot delete a user attached exclusively to another OWNER',
      );
    }

    const deactivatedUser = await this.prisma.user.update({
      where: { id },
      data: { isActive: false },
      select: SAFE_USER_SELECT,
    });

    this.auditLogger.log({
      userId: actor.id,
      action: 'users.delete',
      resource: `users/${id}`,
      requestId,
      status: 'SUCCESS',
      metadata: {
        actorRole: actor.role,
        targetRole: target.role,
        mode: 'deactivate',
      },
    });

    return deactivatedUser;
  }

  private canManagerAccessTenant(
    tenantContracts: TargetScopeRecord['tenantContracts'],
    managerId: string,
  ): boolean {
    if (tenantContracts.length === 0) {
      return true;
    }

    return tenantContracts.every((contract) =>
      contract.room.building.managers.some(
        (entry) => entry.managerId === managerId,
      ),
    );
  }

  private isExclusivelyAttachedToOtherOwner(
    target: TargetScopeRecord,
    ownerId: string,
  ): boolean {
    if (target.role === UserRole.MANAGER) {
      return (
        target.managedBuildings.length > 0 &&
        target.managedBuildings.every(
          (entry) => entry.building.ownerId !== ownerId,
        )
      );
    }

    if (target.role === UserRole.TENANT) {
      return (
        target.tenantContracts.length > 0 &&
        target.tenantContracts.every(
          (contract) => contract.room.building.ownerId !== ownerId,
        )
      );
    }

    return false;
  }

  private normalizeOptionalString(
    value: string | null | undefined,
  ): string | null | undefined {
    if (value === undefined) {
      return undefined;
    }
    if (value === null) {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
}
