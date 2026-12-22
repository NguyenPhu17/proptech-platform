import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { listBuildings } from '../api/buildings.api';
import { listInvoices } from '../api/invoices.api';
import { listRooms } from '../api/rooms.api';
import { useAuth } from '../contexts/AuthContext';
import type {
  Building,
  Invoice,
  InvoiceStatus,
  Room,
} from '../types/models';
import {
  formatCurrencyVnd,
  formatDate,
  getErrorMessage,
  toValidBillingMonth,
} from '../utils/format';

const INVOICE_STATUS_BADGE_CLASSES: Record<InvoiceStatus, string> = {
  PAID: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
  PENDING: 'bg-amber-50 text-amber-700 ring-amber-600/20',
  OVERDUE: 'bg-rose-50 text-rose-700 ring-rose-600/20',
  CANCELLED: 'bg-slate-100 text-slate-600 ring-slate-500/20',
};

interface StatusAggregate {
  count: number;
  amount: number;
}

interface BuildingSummaryRow {
  building: Building;
  totalRooms: number;
  occupiedRooms: number;
  vacantRooms: number;
  maintenanceRooms: number;
  occupancyRate: number;
  paidAmount: number;
  pendingAmount: number;
  overdueAmount: number;
  invoiceCount: number;
}

function toSafeNumber(value: string | number): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function formatPercent(value: number): string {
  if (!Number.isFinite(value)) {
    return '0.0%';
  }
  return `${value.toFixed(1)}%`;
}

export function DashboardPage() {
  const { user } = useAuth();
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);

  const [buildingFilter, setBuildingFilter] = useState('');
  const [billingMonthFilter, setBillingMonthFilter] = useState('');

  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);

  useEffect(() => {
    let isCancelled = false;

    async function loadBuildings() {
      try {
        const data = await listBuildings();
        if (!isCancelled) {
          setBuildings(data);
        }
      } catch (error) {
        if (!isCancelled) {
          setPageError(getErrorMessage(error, 'Failed to load buildings.'));
        }
      }
    }

    void loadBuildings();
    return () => {
      isCancelled = true;
    };
  }, []);

  const billingMonthQuery = toValidBillingMonth(billingMonthFilter);

  const loadDashboardData = useCallback(async () => {
    setIsLoading(true);
    setPageError(null);
    try {
      const [roomsData, invoicesData] = await Promise.all([
        listRooms({
          buildingId: buildingFilter || undefined,
        }),
        listInvoices({
          buildingId: buildingFilter || undefined,
          billingMonth: billingMonthQuery,
        }),
      ]);
      setRooms(roomsData);
      setInvoices(invoicesData);
    } catch (error) {
      setPageError(getErrorMessage(error, 'Failed to load dashboard data.'));
    } finally {
      setIsLoading(false);
    }
  }, [buildingFilter, billingMonthQuery]);

  useEffect(() => {
    void loadDashboardData();
  }, [loadDashboardData]);

  const revenueStats = useMemo(() => {
    const byStatus: Record<InvoiceStatus, StatusAggregate> = {
      PAID: { count: 0, amount: 0 },
      PENDING: { count: 0, amount: 0 },
      OVERDUE: { count: 0, amount: 0 },
      CANCELLED: { count: 0, amount: 0 },
    };

    for (const invoice of invoices) {
      byStatus[invoice.status].count += 1;
      byStatus[invoice.status].amount += toSafeNumber(invoice.totalAmount);
    }

    const billedTotal =
      byStatus.PAID.amount + byStatus.PENDING.amount + byStatus.OVERDUE.amount;
    const billedCount =
      byStatus.PAID.count + byStatus.PENDING.count + byStatus.OVERDUE.count;
    const collectionRate =
      billedTotal > 0 ? (byStatus.PAID.amount / billedTotal) * 100 : 0;

    return {
      byStatus,
      billedTotal,
      billedCount,
      collectionRate,
      paidShare: billedTotal > 0 ? (byStatus.PAID.amount / billedTotal) * 100 : 0,
      pendingShare:
        billedTotal > 0 ? (byStatus.PENDING.amount / billedTotal) * 100 : 0,
      overdueShare:
        billedTotal > 0 ? (byStatus.OVERDUE.amount / billedTotal) * 100 : 0,
    };
  }, [invoices]);

  const occupancyStats = useMemo(() => {
    let occupied = 0;
    let vacant = 0;
    let maintenance = 0;

    for (const room of rooms) {
      if (room.status === 'OCCUPIED') occupied += 1;
      else if (room.status === 'VACANT') vacant += 1;
      else if (room.status === 'MAINTENANCE') maintenance += 1;
    }

    const total = rooms.length;
    const occupancyRate = total > 0 ? (occupied / total) * 100 : 0;

    return {
      total,
      occupied,
      vacant,
      maintenance,
      occupancyRate,
      occupiedShare: total > 0 ? (occupied / total) * 100 : 0,
      vacantShare: total > 0 ? (vacant / total) * 100 : 0,
      maintenanceShare: total > 0 ? (maintenance / total) * 100 : 0,
    };
  }, [rooms]);

  const buildingSummaries = useMemo<BuildingSummaryRow[]>(() => {
    const displayedBuildings = buildingFilter
      ? buildings.filter((building) => building.id === buildingFilter)
      : buildings;

    const roomStats = new Map<
      string,
      { total: number; occupied: number; vacant: number; maintenance: number }
    >();
    const invoiceStats = new Map<
      string,
      { paid: number; pending: number; overdue: number; count: number }
    >();

    for (const room of rooms) {
      const entry = roomStats.get(room.buildingId) ?? {
        total: 0,
        occupied: 0,
        vacant: 0,
        maintenance: 0,
      };
      entry.total += 1;
      if (room.status === 'OCCUPIED') entry.occupied += 1;
      else if (room.status === 'VACANT') entry.vacant += 1;
      else if (room.status === 'MAINTENANCE') entry.maintenance += 1;
      roomStats.set(room.buildingId, entry);
    }

    for (const invoice of invoices) {
      const buildingId = invoice.room.buildingId;
      const entry = invoiceStats.get(buildingId) ?? {
        paid: 0,
        pending: 0,
        overdue: 0,
        count: 0,
      };
      const amount = toSafeNumber(invoice.totalAmount);
      if (invoice.status === 'PAID') entry.paid += amount;
      else if (invoice.status === 'PENDING') entry.pending += amount;
      else if (invoice.status === 'OVERDUE') entry.overdue += amount;
      if (invoice.status !== 'CANCELLED') {
        entry.count += 1;
      }
      invoiceStats.set(buildingId, entry);
    }

    return displayedBuildings.map((building) => {
      const r = roomStats.get(building.id) ?? {
        total: 0,
        occupied: 0,
        vacant: 0,
        maintenance: 0,
      };
      const inv = invoiceStats.get(building.id) ?? {
        paid: 0,
        pending: 0,
        overdue: 0,
        count: 0,
      };
      return {
        building,
        totalRooms: r.total,
        occupiedRooms: r.occupied,
        vacantRooms: r.vacant,
        maintenanceRooms: r.maintenance,
        occupancyRate: r.total > 0 ? (r.occupied / r.total) * 100 : 0,
        paidAmount: inv.paid,
        pendingAmount: inv.pending,
        overdueAmount: inv.overdue,
        invoiceCount: inv.count,
      };
    });
  }, [buildings, buildingFilter, rooms, invoices]);

  const highlightedInvoices = useMemo(() => {
    const priorityOrder: Record<InvoiceStatus, number> = {
      OVERDUE: 0,
      PENDING: 1,
      PAID: 2,
      CANCELLED: 3,
    };

    return [...invoices]
      .sort((a, b) => {
        const statusDiff = priorityOrder[a.status] - priorityOrder[b.status];
        if (statusDiff !== 0) {
          return statusDiff;
        }
        const monthDiff = b.billingMonth.localeCompare(a.billingMonth);
        if (monthDiff !== 0) {
          return monthDiff;
        }
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      })
      .slice(0, 8);
  }, [invoices]);

  const hasActiveFilters =
    buildingFilter.length > 0 || billingMonthFilter.length > 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Revenue & Occupancy Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            {user?.role === 'OWNER'
              ? 'Portfolio-wide revenue breakdown by invoice status and room occupancy metrics.'
              : 'Revenue breakdown and room occupancy across your assigned buildings.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/meter-readings"
            className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
          >
            Meter Readings
          </Link>
          <Link
            to="/invoices"
            className="inline-flex items-center justify-center rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700"
          >
            Manage Invoices
          </Link>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="min-w-[200px] flex-1 sm:max-w-xs">
          <label
            htmlFor="dashboard-building-filter"
            className="block text-xs font-medium uppercase tracking-wide text-slate-500"
          >
            Building
          </label>
          <select
            id="dashboard-building-filter"
            value={buildingFilter}
            onChange={(event) => setBuildingFilter(event.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          >
            <option value="">All accessible buildings</option>
            {buildings.map((building) => (
              <option key={building.id} value={building.id}>
                {building.name}
              </option>
            ))}
          </select>
        </div>

        <div className="w-full sm:w-48">
          <label
            htmlFor="dashboard-month-filter"
            className="block text-xs font-medium uppercase tracking-wide text-slate-500"
          >
            Billing Month
          </label>
          <input
            id="dashboard-month-filter"
            type="month"
            value={billingMonthFilter}
            onChange={(event) => setBillingMonthFilter(event.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
        </div>

        <div className="flex items-center gap-2">
          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setBuildingFilter('');
                setBillingMonthFilter('');
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadDashboardData()}
            disabled={isLoading}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
          >
            Refresh
          </button>
        </div>
      </div>

      {pageError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
        >
          {pageError}
        </div>
      )}

      {isLoading ? (
        <div className="flex items-center justify-center rounded-xl border border-slate-200 bg-white py-16">
          <div className="flex items-center gap-3 text-sm text-slate-500">
            <span className="h-5 w-5 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
            <span>Loading dashboard metrics...</span>
          </div>
        </div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Total Billed
              </p>
              <p className="mt-2 text-2xl font-bold text-slate-900">
                {formatCurrencyVnd(revenueStats.billedTotal)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {revenueStats.billedCount} active invoice
                {revenueStats.billedCount === 1 ? '' : 's'} · Collection{' '}
                <span className="font-semibold text-indigo-700">
                  {formatPercent(revenueStats.collectionRate)}
                </span>
              </p>
            </div>

            <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">
                  Paid Revenue
                </p>
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-700">
                  {revenueStats.byStatus.PAID.count}
                </span>
              </div>
              <p className="mt-2 text-2xl font-bold text-emerald-900">
                {formatCurrencyVnd(revenueStats.byStatus.PAID.amount)}
              </p>
              <p className="mt-1 text-xs text-emerald-700/90">
                {formatPercent(revenueStats.paidShare)} of billed total
              </p>
            </div>

            <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">
                  Pending Revenue
                </p>
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-700">
                  {revenueStats.byStatus.PENDING.count}
                </span>
              </div>
              <p className="mt-2 text-2xl font-bold text-amber-900">
                {formatCurrencyVnd(revenueStats.byStatus.PENDING.amount)}
              </p>
              <p className="mt-1 text-xs text-amber-700/90">
                {formatPercent(revenueStats.pendingShare)} of billed total
              </p>
            </div>

            <div className="rounded-xl border border-rose-200 bg-rose-50/40 p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wide text-rose-700">
                  Overdue Revenue
                </p>
                <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-700">
                  {revenueStats.byStatus.OVERDUE.count}
                </span>
              </div>
              <p className="mt-2 text-2xl font-bold text-rose-900">
                {formatCurrencyVnd(revenueStats.byStatus.OVERDUE.amount)}
              </p>
              <p className="mt-1 text-xs text-rose-700/90">
                {formatPercent(revenueStats.overdueShare)} of billed total
              </p>
            </div>

            <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-5 shadow-sm">
              <p className="text-xs font-semibold uppercase tracking-wide text-indigo-700">
                Room Occupancy
              </p>
              <p className="mt-2 text-2xl font-bold text-indigo-900">
                {formatPercent(occupancyStats.occupancyRate)}
              </p>
              <p className="mt-1 text-xs text-indigo-700/90">
                {occupancyStats.occupied} / {occupancyStats.total} rooms occupied
              </p>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-slate-900">
                  Revenue Distribution
                </h2>
                <span className="text-xs text-slate-500">
                  {billingMonthQuery || 'All billing months'}
                </span>
              </div>

              <div className="mt-4 flex h-3 w-full overflow-hidden rounded-full bg-slate-100">
                {revenueStats.paidShare > 0 && (
                  <div
                    className="bg-emerald-500 transition-all"
                    style={{ width: `${revenueStats.paidShare}%` }}
                    title={`Paid: ${formatPercent(revenueStats.paidShare)}`}
                  />
                )}
                {revenueStats.pendingShare > 0 && (
                  <div
                    className="bg-amber-400 transition-all"
                    style={{ width: `${revenueStats.pendingShare}%` }}
                    title={`Pending: ${formatPercent(revenueStats.pendingShare)}`}
                  />
                )}
                {revenueStats.overdueShare > 0 && (
                  <div
                    className="bg-rose-500 transition-all"
                    style={{ width: `${revenueStats.overdueShare}%` }}
                    title={`Overdue: ${formatPercent(revenueStats.overdueShare)}`}
                  />
                )}
              </div>

              <div className="mt-4 grid grid-cols-3 gap-3 text-sm">
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
                    <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
                    <span>PAID</span>
                  </div>
                  <p className="mt-1 font-semibold text-slate-900">
                    {formatCurrencyVnd(revenueStats.byStatus.PAID.amount)}
                  </p>
                  <p className="text-xs text-slate-500">
                    {revenueStats.byStatus.PAID.count} invoices
                  </p>
                </div>
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
                    <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                    <span>PENDING</span>
                  </div>
                  <p className="mt-1 font-semibold text-slate-900">
                    {formatCurrencyVnd(revenueStats.byStatus.PENDING.amount)}
                  </p>
                  <p className="text-xs text-slate-500">
                    {revenueStats.byStatus.PENDING.count} invoices
                  </p>
                </div>
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
                    <span className="h-2.5 w-2.5 rounded-full bg-rose-500" />
                    <span>OVERDUE</span>
                  </div>
                  <p className="mt-1 font-semibold text-slate-900">
                    {formatCurrencyVnd(revenueStats.byStatus.OVERDUE.amount)}
                  </p>
                  <p className="text-xs text-slate-500">
                    {revenueStats.byStatus.OVERDUE.count} invoices
                  </p>
                </div>
              </div>

              {revenueStats.byStatus.CANCELLED.count > 0 && (
                <p className="mt-3 border-t border-slate-100 pt-2.5 text-xs text-slate-500">
                  Excluded {revenueStats.byStatus.CANCELLED.count} cancelled
                  invoice{revenueStats.byStatus.CANCELLED.count === 1 ? '' : 's'}{' '}
                  ({formatCurrencyVnd(revenueStats.byStatus.CANCELLED.amount)}).
                </p>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-slate-900">
                  Room Occupancy Breakdown
                </h2>
                <Link
                  to="/rooms"
                  className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
                >
                  View rooms
                </Link>
              </div>

              <div className="mt-4 flex h-3 w-full overflow-hidden rounded-full bg-slate-100">
                {occupancyStats.occupiedShare > 0 && (
                  <div
                    className="bg-indigo-600 transition-all"
                    style={{ width: `${occupancyStats.occupiedShare}%` }}
                    title={`Occupied: ${occupancyStats.occupied}`}
                  />
                )}
                {occupancyStats.vacantShare > 0 && (
                  <div
                    className="bg-emerald-500 transition-all"
                    style={{ width: `${occupancyStats.vacantShare}%` }}
                    title={`Vacant: ${occupancyStats.vacant}`}
                  />
                )}
                {occupancyStats.maintenanceShare > 0 && (
                  <div
                    className="bg-amber-400 transition-all"
                    style={{ width: `${occupancyStats.maintenanceShare}%` }}
                    title={`Maintenance: ${occupancyStats.maintenance}`}
                  />
                )}
              </div>

              <div className="mt-4 grid grid-cols-3 gap-3 text-sm">
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
                    <span className="h-2.5 w-2.5 rounded-full bg-indigo-600" />
                    <span>OCCUPIED</span>
                  </div>
                  <p className="mt-1 text-lg font-semibold text-slate-900">
                    {occupancyStats.occupied}
                  </p>
                  <p className="text-xs text-slate-500">
                    {formatPercent(occupancyStats.occupiedShare)}
                  </p>
                </div>
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
                    <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
                    <span>VACANT</span>
                  </div>
                  <p className="mt-1 text-lg font-semibold text-slate-900">
                    {occupancyStats.vacant}
                  </p>
                  <p className="text-xs text-slate-500">
                    {formatPercent(occupancyStats.vacantShare)}
                  </p>
                </div>
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
                    <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
                    <span>MAINTENANCE</span>
                  </div>
                  <p className="mt-1 text-lg font-semibold text-slate-900">
                    {occupancyStats.maintenance}
                  </p>
                  <p className="text-xs text-slate-500">
                    {formatPercent(occupancyStats.maintenanceShare)}
                  </p>
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Per-Building Summary
                </h2>
                <p className="text-xs text-slate-500">
                  Room occupancy and invoice totals grouped by building.
                </p>
              </div>
              <Link
                to="/buildings"
                className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
              >
                Manage buildings
              </Link>
            </div>

            {buildingSummaries.length === 0 ? (
              <div className="px-5 py-10 text-center text-sm text-slate-500">
                No buildings found for the selected filters.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-sm">
                  <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-5 py-3">Building</th>
                      <th className="px-4 py-3 text-right">Rooms</th>
                      <th className="px-4 py-3">Occupancy</th>
                      <th className="px-4 py-3 text-right">Paid</th>
                      <th className="px-4 py-3 text-right">Pending</th>
                      <th className="px-4 py-3 text-right">Overdue</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {buildingSummaries.map((row) => (
                      <tr key={row.building.id} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3">
                          <p className="font-medium text-slate-900">
                            {row.building.name}
                          </p>
                          <p className="text-xs text-slate-500">
                            {row.building.address}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <p className="font-medium text-slate-900">
                            {row.occupiedRooms}/{row.totalRooms}
                          </p>
                          <p className="text-xs text-slate-500">
                            {row.vacantRooms} vac · {row.maintenanceRooms} maint
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <div className="h-2 w-20 overflow-hidden rounded-full bg-slate-100">
                              <div
                                className="h-full bg-indigo-600"
                                style={{ width: `${row.occupancyRate}%` }}
                              />
                            </div>
                            <span className="text-xs font-medium text-slate-700">
                              {formatPercent(row.occupancyRate)}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-medium text-emerald-700">
                          {formatCurrencyVnd(row.paidAmount)}
                        </td>
                        <td className="px-4 py-3 text-right font-medium text-amber-700">
                          {formatCurrencyVnd(row.pendingAmount)}
                        </td>
                        <td className="px-4 py-3 text-right font-medium text-rose-700">
                          {formatCurrencyVnd(row.overdueAmount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Overdue & Recent Invoices
                </h2>
                <p className="text-xs text-slate-500">
                  Overdue items are surfaced first so you can follow up quickly.
                </p>
              </div>
              <div className="flex items-center gap-3 text-xs font-medium">
                <Link
                  to="/meter-readings"
                  className="text-slate-600 hover:text-slate-900"
                >
                  Record readings
                </Link>
                <Link
                  to="/invoices"
                  className="text-indigo-600 hover:text-indigo-700"
                >
                  View all invoices
                </Link>
              </div>
            </div>

            {highlightedInvoices.length === 0 ? (
              <div className="px-5 py-10 text-center text-sm text-slate-500">
                No invoices match the current filters.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-sm">
                  <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-5 py-3">Room / Building</th>
                      <th className="px-4 py-3">Tenant</th>
                      <th className="px-4 py-3">Month</th>
                      <th className="px-4 py-3">Due Date</th>
                      <th className="px-4 py-3 text-right">Total</th>
                      <th className="px-4 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {highlightedInvoices.map((invoice) => (
                      <tr key={invoice.id} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3">
                          <p className="font-medium text-slate-900">
                            Room {invoice.room.code}
                          </p>
                          <p className="text-xs text-slate-500">
                            {invoice.room.building.name}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-800">
                            {invoice.contract.tenant.fullName}
                          </p>
                          <p className="text-xs text-slate-500">
                            {invoice.contract.tenant.email}
                          </p>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-700">
                          {invoice.billingMonth}
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {formatDate(invoice.dueDate)}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-slate-900">
                          {formatCurrencyVnd(invoice.totalAmount)}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${INVOICE_STATUS_BADGE_CLASSES[invoice.status]}`}
                          >
                            {invoice.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
