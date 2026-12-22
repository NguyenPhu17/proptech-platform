import {
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';
import { AuditLoggerService } from '../common/logger/audit-logger.service';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { JwtPayload, SAFE_USER_SELECT } from './strategies/jwt.strategy';

const BCRYPT_SALT_ROUNDS = 10;

export interface LoginResponse {
  accessToken: string;
  user: AuthenticatedUser;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly auditLogger: AuditLoggerService,
  ) {}

  async login(dto: LoginDto, requestId: string): Promise<LoginResponse> {
    const email = dto.email.trim().toLowerCase();

    const user = await this.prisma.user.findUnique({
      where: { email },
      select: {
        ...SAFE_USER_SELECT,
        passwordHash: true,
      },
    });

    if (!user) {
      this.auditLogger.log({
        userId: null,
        action: 'auth.login',
        resource: 'auth',
        requestId,
        status: 'FAILURE',
        metadata: { email, reason: 'invalid_credentials' },
      });
      throw new UnauthorizedException('Invalid email or password');
    }

    const isPasswordValid = await bcrypt.compare(
      dto.password,
      user.passwordHash,
    );

    if (!isPasswordValid) {
      this.auditLogger.log({
        userId: user.id,
        action: 'auth.login',
        resource: 'auth',
        requestId,
        status: 'FAILURE',
        metadata: { email, reason: 'invalid_credentials' },
      });
      throw new UnauthorizedException('Invalid email or password');
    }

    if (!user.isActive) {
      this.auditLogger.log({
        userId: user.id,
        action: 'auth.login',
        resource: 'auth',
        requestId,
        status: 'FAILURE',
        metadata: { email, reason: 'user_inactive' },
      });
      throw new UnauthorizedException('Account is inactive');
    }

    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      role: user.role,
    };

    const accessToken = await this.jwtService.signAsync(payload);
    const safeUser: AuthenticatedUser = {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      telegramChatId: user.telegramChatId,
      role: user.role,
      isActive: user.isActive,
      createdAt: user.createdAt,
    };

    this.auditLogger.log({
      userId: user.id,
      action: 'auth.login',
      resource: 'auth',
      requestId,
      status: 'SUCCESS',
      metadata: { role: user.role },
    });

    return {
      accessToken,
      user: safeUser,
    };
  }

  async register(
    dto: RegisterDto,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<AuthenticatedUser> {
    const email = dto.email.trim().toLowerCase();

    if (dto.role === UserRole.OWNER) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'auth.register',
        resource: 'users',
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: dto.role,
          reason: 'cannot_create_owner',
        },
      });
      throw new ForbiddenException(
        'Creating OWNER accounts via registration is not allowed',
      );
    }

    if (actor.role === UserRole.MANAGER && dto.role !== UserRole.TENANT) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'auth.register',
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

    if (actor.role !== UserRole.OWNER && actor.role !== UserRole.MANAGER) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'auth.register',
        resource: 'users',
        requestId,
        status: 'DENIED',
        metadata: {
          actorRole: actor.role,
          targetRole: dto.role,
          reason: 'insufficient_role',
        },
      });
      throw new ForbiddenException('Insufficient permissions to register users');
    }

    const existingUser = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });

    if (existingUser) {
      this.auditLogger.log({
        userId: actor.id,
        action: 'auth.register',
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
          phone: this.normalizeOptionalString(dto.phone),
          telegramChatId: this.normalizeOptionalString(dto.telegramChatId),
          isActive: true,
        },
        select: SAFE_USER_SELECT,
      });

      this.auditLogger.log({
        userId: actor.id,
        action: 'auth.register',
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
          action: 'auth.register',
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

  private normalizeOptionalString(
    value: string | null | undefined,
  ): string | null {
    if (value === undefined || value === null) {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
}
