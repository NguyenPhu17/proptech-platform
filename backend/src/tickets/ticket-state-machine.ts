import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { TicketStatus, UserRole } from '@prisma/client';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator';

export interface TicketTransitionRule {
  from: TicketStatus;
  to: TicketStatus;
  allowedRoles: readonly UserRole[];
  allowCreatingTenant: boolean;
}

export const ALLOWED_TICKET_TRANSITIONS: readonly TicketTransitionRule[] = [
  {
    from: TicketStatus.OPEN,
    to: TicketStatus.IN_PROGRESS,
    allowedRoles: [UserRole.OWNER, UserRole.MANAGER],
    allowCreatingTenant: false,
  },
  {
    from: TicketStatus.IN_PROGRESS,
    to: TicketStatus.RESOLVED,
    allowedRoles: [UserRole.OWNER, UserRole.MANAGER],
    allowCreatingTenant: false,
  },
  {
    from: TicketStatus.RESOLVED,
    to: TicketStatus.CLOSED,
    allowedRoles: [UserRole.OWNER, UserRole.MANAGER],
    allowCreatingTenant: true,
  },
  {
    from: TicketStatus.RESOLVED,
    to: TicketStatus.IN_PROGRESS,
    allowedRoles: [UserRole.OWNER, UserRole.MANAGER],
    allowCreatingTenant: true,
  },
];

export function getTicketTransitionRule(
  fromStatus: TicketStatus,
  toStatus: TicketStatus,
): TicketTransitionRule | null {
  return (
    ALLOWED_TICKET_TRANSITIONS.find(
      (rule) => rule.from === fromStatus && rule.to === toStatus,
    ) ?? null
  );
}

export function canActorPerformTransition(
  rule: TicketTransitionRule,
  actor: Pick<AuthenticatedUser, 'id' | 'role'>,
  createdBy: string,
): boolean {
  if (rule.allowedRoles.includes(actor.role)) {
    return true;
  }

  return (
    rule.allowCreatingTenant &&
    actor.role === UserRole.TENANT &&
    actor.id === createdBy
  );
}

export function assertTicketStatusTransition(
  fromStatus: TicketStatus,
  toStatus: TicketStatus,
  actor: Pick<AuthenticatedUser, 'id' | 'role'>,
  createdBy: string,
): TicketTransitionRule {
  const rule = getTicketTransitionRule(fromStatus, toStatus);
  if (!rule) {
    throw new BadRequestException(
      `Invalid ticket status transition from ${fromStatus} to ${toStatus}`,
    );
  }

  if (!canActorPerformTransition(rule, actor, createdBy)) {
    throw new ForbiddenException(
      `Role ${actor.role} is not allowed to transition ticket from ${fromStatus} to ${toStatus}`,
    );
  }

  return rule;
}
