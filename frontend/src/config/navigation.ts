import type { UserRole } from '../types/auth';

export type NavIconName =
  | 'dashboard'
  | 'buildings'
  | 'rooms'
  | 'contracts'
  | 'users'
  | 'meters'
  | 'invoices'
  | 'tickets'
  | 'overview';

export interface NavItem {
  label: string;
  to: string;
  roles: UserRole[];
  icon: NavIconName;
}

export const ROLE_LABELS: Record<UserRole, string> = {
  OWNER: 'Owner',
  MANAGER: 'Manager',
  TENANT: 'Tenant',
};

export const ROLE_BADGE_CLASSES: Record<UserRole, string> = {
  OWNER: 'bg-indigo-50 text-indigo-700 ring-indigo-600/20',
  MANAGER: 'bg-sky-50 text-sky-700 ring-sky-600/20',
  TENANT: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
};

export const NAV_ITEMS: NavItem[] = [
  {
    label: 'Dashboard',
    to: '/dashboard',
    roles: ['OWNER', 'MANAGER'],
    icon: 'dashboard',
  },
  {
    label: 'Buildings',
    to: '/buildings',
    roles: ['OWNER', 'MANAGER'],
    icon: 'buildings',
  },
  {
    label: 'Rooms',
    to: '/rooms',
    roles: ['OWNER', 'MANAGER'],
    icon: 'rooms',
  },
  {
    label: 'Contracts',
    to: '/contracts',
    roles: ['OWNER', 'MANAGER'],
    icon: 'contracts',
  },
  {
    label: 'Users',
    to: '/users',
    roles: ['OWNER', 'MANAGER'],
    icon: 'users',
  },
  {
    label: 'Meter Readings',
    to: '/meter-readings',
    roles: ['OWNER', 'MANAGER'],
    icon: 'meters',
  },
  {
    label: 'Invoices',
    to: '/invoices',
    roles: ['OWNER', 'MANAGER'],
    icon: 'invoices',
  },
  {
    label: 'Overview',
    to: '/tenant/overview',
    roles: ['TENANT'],
    icon: 'overview',
  },
  {
    label: 'My Invoices',
    to: '/tenant/invoices',
    roles: ['TENANT'],
    icon: 'invoices',
  },
  {
    label: 'Tickets',
    to: '/tickets',
    roles: ['OWNER', 'MANAGER', 'TENANT'],
    icon: 'tickets',
  },
];

export function getDefaultRouteForRole(role: UserRole): string {
  return role === 'TENANT' ? '/tenant/overview' : '/dashboard';
}

export function getNavItemsForRole(role: UserRole): NavItem[] {
  return NAV_ITEMS.filter((item) => item.roles.includes(role));
}
