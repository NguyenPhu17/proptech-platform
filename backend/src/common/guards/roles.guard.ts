import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@prisma/client';
import type { Request } from 'express';
import { AuthenticatedUser } from '../decorators/current-user.decorator';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { AuditLoggerService } from '../logger/audit-logger.service';

type RequestWithUser = Request & {
  id?: string | number | object;
  user?: AuthenticatedUser;
};

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auditLogger: AuditLoggerService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<UserRole[]>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const user = request.user;

    if (!user || !requiredRoles.includes(user.role)) {
      const requestId =
        typeof request.id === 'string' && request.id.length > 0
          ? request.id
          : 'unknown';

      this.auditLogger.log({
        userId: user?.id ?? null,
        action: 'authz.role_check',
        resource: `${request.method} ${request.originalUrl ?? request.url}`,
        requestId,
        status: 'DENIED',
        metadata: {
          userRole: user?.role ?? null,
          requiredRoles,
        },
      });

      throw new ForbiddenException('Insufficient permissions');
    }

    return true;
  }
}
