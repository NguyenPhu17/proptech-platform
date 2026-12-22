import { useState } from 'react';
import { updateTicketStatus } from '../../api/tickets.api';
import type { AuthUser, UserRole } from '../../types/auth';
import type { Ticket, TicketStatus } from '../../types/models';
import { getErrorMessage } from '../../utils/format';

interface TicketTransitionOption {
  from: TicketStatus;
  to: TicketStatus;
  allowedRoles: readonly UserRole[];
  allowCreatingTenant: boolean;
  label: string;
  compactLabel: string;
  buttonClasses: string;
}

const TICKET_TRANSITION_OPTIONS: readonly TicketTransitionOption[] = [
  {
    from: 'OPEN',
    to: 'IN_PROGRESS',
    allowedRoles: ['OWNER', 'MANAGER'],
    allowCreatingTenant: false,
    label: 'Start Progress',
    compactLabel: 'Start',
    buttonClasses:
      'border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100',
  },
  {
    from: 'IN_PROGRESS',
    to: 'RESOLVED',
    allowedRoles: ['OWNER', 'MANAGER'],
    allowCreatingTenant: false,
    label: 'Mark Resolved',
    compactLabel: 'Resolve',
    buttonClasses:
      'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100',
  },
  {
    from: 'RESOLVED',
    to: 'CLOSED',
    allowedRoles: ['OWNER', 'MANAGER'],
    allowCreatingTenant: true,
    label: 'Close Ticket',
    compactLabel: 'Close',
    buttonClasses:
      'border-slate-300 bg-slate-900 text-white hover:bg-slate-800',
  },
  {
    from: 'RESOLVED',
    to: 'IN_PROGRESS',
    allowedRoles: ['OWNER', 'MANAGER'],
    allowCreatingTenant: true,
    label: 'Reopen / Not Resolved',
    compactLabel: 'Reopen',
    buttonClasses:
      'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100',
  },
];

function getAllowedTransitions(
  ticket: Pick<Ticket, 'status' | 'createdBy'>,
  user: Pick<AuthUser, 'id' | 'role'>,
): TicketTransitionOption[] {
  if (ticket.status === 'CLOSED') {
    return [];
  }

  return TICKET_TRANSITION_OPTIONS.filter((option) => {
    if (option.from !== ticket.status) {
      return false;
    }
    if (option.allowedRoles.includes(user.role)) {
      return true;
    }
    return (
      option.allowCreatingTenant &&
      user.role === 'TENANT' &&
      user.id === ticket.createdBy
    );
  });
}

export interface TicketStatusActionsProps {
  ticket: Pick<Ticket, 'id' | 'status' | 'createdBy'>;
  user: Pick<AuthUser, 'id' | 'role'>;
  compact?: boolean;
  onUpdated: (updated: Ticket) => void;
  onError?: (message: string) => void;
}

export function TicketStatusActions({
  ticket,
  user,
  compact = false,
  onUpdated,
  onError,
}: TicketStatusActionsProps) {
  const [activeTarget, setActiveTarget] = useState<TicketStatus | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const transitions = getAllowedTransitions(ticket, user);

  if (transitions.length === 0) {
    if (compact) {
      return null;
    }
    return (
      <p className="text-xs text-slate-500">
        {ticket.status === 'CLOSED'
          ? 'This ticket is closed. No further transitions are available.'
          : 'No status actions are available for your role at this stage.'}
      </p>
    );
  }

  const handleTransition = async (targetStatus: TicketStatus) => {
    setLocalError(null);
    setActiveTarget(targetStatus);
    try {
      const updated = await updateTicketStatus(ticket.id, {
        status: targetStatus,
      });
      onUpdated(updated);
    } catch (error) {
      const message = getErrorMessage(
        error,
        `Failed to update ticket status to ${targetStatus}.`,
      );
      if (onError) {
        onError(message);
      } else {
        setLocalError(message);
      }
    } finally {
      setActiveTarget(null);
    }
  };

  return (
    <div className={compact ? 'inline-flex flex-wrap items-center gap-1.5' : 'space-y-2'}>
      <div className="flex flex-wrap items-center gap-2">
        {transitions.map((transition) => {
          const isPending = activeTarget === transition.to;
          const isDisabled = activeTarget !== null;

          return (
            <button
              key={`${transition.from}-${transition.to}`}
              type="button"
              disabled={isDisabled}
              onClick={() => void handleTransition(transition.to)}
              className={`inline-flex items-center gap-1.5 rounded-lg border font-medium transition disabled:cursor-not-allowed disabled:opacity-60 ${
                compact ? 'px-2.5 py-1 text-xs' : 'px-3.5 py-2 text-sm'
              } ${transition.buttonClasses}`}
            >
              {isPending && (
                <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
              )}
              <span>{compact ? transition.compactLabel : transition.label}</span>
            </button>
          );
        })}
      </div>

      {!onError && localError && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
        >
          {localError}
        </div>
      )}
    </div>
  );
}
