import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import { listBuildings } from '../api/buildings.api';
import {
  listInvoices,
  markInvoicePaid,
  runBilling,
  type RunBillingResponse,
} from '../api/invoices.api';
import { AttachmentList } from '../components/files/AttachmentList';
import { PresignedFileUpload } from '../components/files/PresignedFileUpload';
import { Modal } from '../components/ui/Modal';
import type { Building, Invoice, InvoiceStatus } from '../types/models';
import {
  BILLING_MONTH_REGEX,
  formatCurrencyVnd,
  formatDate,
  formatDateTime,
  formatNumber,
  getErrorMessage,
  toValidBillingMonth,
} from '../utils/format';

const MAX_SERVICE_FEE = 999_999_999_999.99;

const INVOICE_STATUS_OPTIONS: InvoiceStatus[] = [
  'PENDING',
  'PAID',
  'OVERDUE',
  'CANCELLED',
];

const INVOICE_STATUS_BADGE_CLASSES: Record<InvoiceStatus, string> = {
  PAID: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20',
  PENDING: 'bg-amber-50 text-amber-700 ring-amber-600/20',
  OVERDUE: 'bg-rose-50 text-rose-700 ring-rose-600/20',
  CANCELLED: 'bg-slate-100 text-slate-600 ring-slate-500/20',
};

interface BillingFormState {
  billingMonth: string;
  buildingId: string;
  serviceFee: string;
}

function getCurrentBillingMonth(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function hasAtMostTwoDecimals(value: string): boolean {
  return /^\d+(\.\d{1,2})?$/.test(value.trim());
}

function toSafeNumber(value: string | number): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function canMarkAsPaid(status: InvoiceStatus): boolean {
  return status === 'PENDING' || status === 'OVERDUE';
}

export function InvoicesPage() {
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);

  const [buildingFilter, setBuildingFilter] = useState('');
  const [billingMonthFilter, setBillingMonthFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<InvoiceStatus | ''>('');

  const [isLoading, setIsLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);

  const [isBillingModalOpen, setIsBillingModalOpen] = useState(false);
  const [billingForm, setBillingForm] = useState<BillingFormState>(() => ({
    billingMonth: getCurrentBillingMonth(),
    buildingId: '',
    serviceFee: '',
  }));
  const [billingFormError, setBillingFormError] = useState<string | null>(null);
  const [isRunningBilling, setIsRunningBilling] = useState(false);
  const [billingResult, setBillingResult] =
    useState<RunBillingResponse | null>(null);

  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [proofsRefreshKey, setProofsRefreshKey] = useState(0);
  const [paidAtInput, setPaidAtInput] = useState('');
  const [isConfirmingPayment, setIsConfirmingPayment] = useState(false);
  const [markPaidError, setMarkPaidError] = useState<string | null>(null);
  const [isMarkingPaid, setIsMarkingPaid] = useState(false);

  const buildingMap = useMemo(() => {
    const map = new Map<string, Building>();
    for (const building of buildings) {
      map.set(building.id, building);
    }
    return map;
  }, [buildings]);

  const summaryStats = useMemo(() => {
    let count = 0;
    let paid = 0;
    let pending = 0;
    let overdue = 0;
    let total = 0;

    for (const invoice of invoices) {
      const amount = toSafeNumber(invoice.totalAmount);
      if (invoice.status === 'PAID') {
        count += 1;
        paid += amount;
        total += amount;
      } else if (invoice.status === 'PENDING') {
        count += 1;
        pending += amount;
        total += amount;
      } else if (invoice.status === 'OVERDUE') {
        count += 1;
        overdue += amount;
        total += amount;
      }
    }

    return { count, paid, pending, overdue, total };
  }, [invoices]);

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

  const loadInvoices = useCallback(async () => {
    setIsLoading(true);
    setPageError(null);
    try {
      const data = await listInvoices({
        buildingId: buildingFilter || undefined,
        billingMonth: billingMonthQuery,
        status: statusFilter || undefined,
      });
      setInvoices(data);
    } catch (error) {
      setPageError(getErrorMessage(error, 'Failed to load invoices.'));
    } finally {
      setIsLoading(false);
    }
  }, [buildingFilter, billingMonthQuery, statusFilter]);

  useEffect(() => {
    void loadInvoices();
  }, [loadInvoices]);

  const openBillingModal = () => {
    setBillingForm({
      billingMonth: billingMonthFilter || getCurrentBillingMonth(),
      buildingId: buildingFilter || '',
      serviceFee: '',
    });
    setBillingFormError(null);
    setIsBillingModalOpen(true);
  };

  const closeBillingModal = () => {
    if (isRunningBilling) return;
    setIsBillingModalOpen(false);
    setBillingFormError(null);
  };

  const handleRunBilling = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBillingFormError(null);
    setFeedbackMessage(null);

    const billingMonth = billingForm.billingMonth.trim();
    if (!BILLING_MONTH_REGEX.test(billingMonth)) {
      setBillingFormError('Billing month must be in YYYY-MM format.');
      return;
    }

    let parsedServiceFee: number | undefined;
    const rawServiceFee = billingForm.serviceFee.trim();
    if (rawServiceFee.length > 0) {
      if (!hasAtMostTwoDecimals(rawServiceFee)) {
        setBillingFormError(
          'Service fee must be a non-negative number with at most 2 decimal places.',
        );
        return;
      }
      const numeric = Number(rawServiceFee);
      if (
        !Number.isFinite(numeric) ||
        numeric < 0 ||
        numeric > MAX_SERVICE_FEE
      ) {
        setBillingFormError(
          `Service fee must be between 0 and ${MAX_SERVICE_FEE}.`,
        );
        return;
      }
      parsedServiceFee = numeric;
    }

    setIsRunningBilling(true);
    try {
      const result = await runBilling({
        billingMonth,
        buildingId: billingForm.buildingId || undefined,
        serviceFee: parsedServiceFee,
      });
      setBillingResult(result);
      setIsBillingModalOpen(false);
      await loadInvoices();
    } catch (error) {
      setBillingFormError(
        getErrorMessage(error, 'Failed to trigger billing run.'),
      );
    } finally {
      setIsRunningBilling(false);
    }
  };

  const openInvoiceDetail = (invoice: Invoice, startPaymentConfirm = false) => {
    setSelectedInvoice(invoice);
    setProofsRefreshKey((prev) => prev + 1);
    setPaidAtInput('');
    setIsConfirmingPayment(startPaymentConfirm && canMarkAsPaid(invoice.status));
    setMarkPaidError(null);
  };

  const closeInvoiceDetail = () => {
    if (isMarkingPaid) return;
    setSelectedInvoice(null);
    setPaidAtInput('');
    setIsConfirmingPayment(false);
    setMarkPaidError(null);
  };

  const handleConfirmMarkPaid = async () => {
    if (!selectedInvoice) return;

    setMarkPaidError(null);
    setFeedbackMessage(null);

    let paidAtIso: string | undefined;
    if (paidAtInput.trim().length > 0) {
      const parsedDate = new Date(paidAtInput);
      if (Number.isNaN(parsedDate.getTime())) {
        setMarkPaidError('Please enter a valid payment date and time.');
        return;
      }
      paidAtIso = parsedDate.toISOString();
    }

    setIsMarkingPaid(true);
    try {
      const updated = await markInvoicePaid(
        selectedInvoice.id,
        paidAtIso ? { paidAt: paidAtIso } : undefined,
      );
      setSelectedInvoice(updated);
      setIsConfirmingPayment(false);
      setPaidAtInput('');
      setFeedbackMessage(
        `Invoice for Room ${updated.room.code} (${updated.billingMonth}) marked as PAID.`,
      );
      await loadInvoices();
    } catch (error) {
      setMarkPaidError(
        getErrorMessage(error, 'Failed to mark invoice as paid.'),
      );
    } finally {
      setIsMarkingPaid(false);
    }
  };

  const billingResultTone = useMemo(() => {
    if (!billingResult) return null;
    if (billingResult.status === 'QUEUED') {
      return 'border-sky-200 bg-sky-50 text-sky-900';
    }
    if ((billingResult.failedCount ?? 0) > 0) {
      return 'border-amber-200 bg-amber-50 text-amber-900';
    }
    if ((billingResult.createdCount ?? 0) > 0) {
      return 'border-emerald-200 bg-emerald-50 text-emerald-900';
    }
    return 'border-sky-200 bg-sky-50 text-sky-900';
  }, [billingResult]);

  const hasActiveFilters =
    buildingFilter.length > 0 ||
    billingMonthFilter.length > 0 ||
    statusFilter.length > 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Invoices & Billing
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Review monthly fee breakdowns, trigger idempotent billing runs,
            verify payment proofs, and mark invoices paid.
          </p>
        </div>

        <button
          type="button"
          onClick={openBillingModal}
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700"
        >
          <span>Run Billing</span>
        </button>
      </div>

      {billingResult && billingResultTone && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3.5 text-sm shadow-sm ${billingResultTone}`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <p className="font-semibold">
                {billingResult.status === 'QUEUED'
                  ? `Billing job queued for ${billingResult.billingMonth}`
                  : (billingResult.createdCount ?? 0) === 0 &&
                      (billingResult.skippedCount ?? 0) > 0
                    ? `Billing run completed for ${billingResult.billingMonth} (no duplicates created)`
                    : `Billing run completed for ${billingResult.billingMonth}`}
              </p>
              <p className="text-xs opacity-90">
                Job ID:{' '}
                <span className="font-mono font-medium">
                  {billingResult.jobId}
                </span>
                {' · '}Scope:{' '}
                {billingResult.buildingId
                  ? (buildingMap.get(billingResult.buildingId)?.name ??
                    billingResult.buildingId)
                  : 'All accessible buildings'}
                {' · '}Service fee:{' '}
                {formatCurrencyVnd(billingResult.serviceFee)}
              </p>
              {billingResult.status === 'COMPLETED' && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs font-semibold">
                  <span className="rounded-full bg-white/80 px-2.5 py-0.5 text-emerald-700 ring-1 ring-inset ring-emerald-600/20">
                    Created: {billingResult.createdCount ?? 0}
                  </span>
                  <span className="rounded-full bg-white/80 px-2.5 py-0.5 text-sky-700 ring-1 ring-inset ring-sky-600/20">
                    Skipped: {billingResult.skippedCount ?? 0}
                  </span>
                  <span className="rounded-full bg-white/80 px-2.5 py-0.5 text-rose-700 ring-1 ring-inset ring-rose-600/20">
                    Failed: {billingResult.failedCount ?? 0}
                  </span>
                  {billingResult.durationMs !== undefined && (
                    <span className="rounded-full bg-white/80 px-2.5 py-0.5 text-slate-700 ring-1 ring-inset ring-slate-500/20">
                      Duration: {formatNumber(billingResult.durationMs)} ms
                    </span>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setBillingResult(null)}
              className="text-xs font-semibold underline-offset-2 hover:underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="min-w-[180px] flex-1 sm:max-w-xs">
          <label
            htmlFor="invoice-building-filter"
            className="block text-xs font-medium uppercase tracking-wide text-slate-500"
          >
            Building
          </label>
          <select
            id="invoice-building-filter"
            value={buildingFilter}
            onChange={(event) => setBuildingFilter(event.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          >
            <option value="">All buildings</option>
            {buildings.map((building) => (
              <option key={building.id} value={building.id}>
                {building.name}
              </option>
            ))}
          </select>
        </div>

        <div className="w-full sm:w-44">
          <label
            htmlFor="invoice-month-filter"
            className="block text-xs font-medium uppercase tracking-wide text-slate-500"
          >
            Billing Month
          </label>
          <input
            id="invoice-month-filter"
            type="month"
            value={billingMonthFilter}
            onChange={(event) => setBillingMonthFilter(event.target.value)}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
        </div>

        <div className="w-full sm:w-44">
          <label
            htmlFor="invoice-status-filter"
            className="block text-xs font-medium uppercase tracking-wide text-slate-500"
          >
            Status
          </label>
          <select
            id="invoice-status-filter"
            value={statusFilter}
            onChange={(event) =>
              setStatusFilter(event.target.value as InvoiceStatus | '')
            }
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          >
            <option value="">All statuses</option>
            {INVOICE_STATUS_OPTIONS.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setBuildingFilter('');
                setBillingMonthFilter('');
                setStatusFilter('');
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadInvoices()}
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

      {feedbackMessage && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700"
        >
          <span>{feedbackMessage}</span>
          <button
            type="button"
            onClick={() => setFeedbackMessage(null)}
            className="text-xs font-medium text-emerald-800 hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Filtered Total ({summaryStats.count})
          </p>
          <p className="mt-1 text-xl font-bold text-slate-900">
            {formatCurrencyVnd(summaryStats.total)}
          </p>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 px-5 py-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">
            Paid
          </p>
          <p className="mt-1 text-xl font-bold text-emerald-900">
            {formatCurrencyVnd(summaryStats.paid)}
          </p>
        </div>
        <div className="rounded-xl border border-amber-200 bg-amber-50/40 px-5 py-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">
            Pending
          </p>
          <p className="mt-1 text-xl font-bold text-amber-900">
            {formatCurrencyVnd(summaryStats.pending)}
          </p>
        </div>
        <div className="rounded-xl border border-rose-200 bg-rose-50/40 px-5 py-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-rose-700">
            Overdue
          </p>
          <p className="mt-1 text-xl font-bold text-rose-900">
            {formatCurrencyVnd(summaryStats.overdue)}
          </p>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        {isLoading ? (
          <div className="flex items-center justify-center py-14">
            <div className="flex items-center gap-3 text-sm text-slate-500">
              <span className="h-5 w-5 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
              <span>Loading invoices...</span>
            </div>
          </div>
        ) : invoices.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <p className="text-sm font-medium text-slate-700">
              No invoices found.
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {hasActiveFilters
                ? 'Try clearing or adjusting your filters.'
                : 'Use "Run Billing" to generate monthly invoices for active contracts.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-3">Room / Building</th>
                  <th className="px-4 py-3">Tenant</th>
                  <th className="px-4 py-3">Month</th>
                  <th className="px-3 py-3 text-right">Rent</th>
                  <th className="px-3 py-3 text-right">Electric</th>
                  <th className="px-3 py-3 text-right">Water</th>
                  <th className="px-3 py-3 text-right">Service</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3">Due</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Paid At</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {invoices.map((invoice) => (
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
                    <td className="px-4 py-3 font-mono text-xs font-medium text-slate-800">
                      {invoice.billingMonth}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-slate-600">
                      {formatCurrencyVnd(invoice.rentAmount)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-slate-600">
                      {formatCurrencyVnd(invoice.electricAmount)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-slate-600">
                      {formatCurrencyVnd(invoice.waterAmount)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right text-slate-600">
                      {formatCurrencyVnd(invoice.serviceFee)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-semibold text-slate-900">
                      {formatCurrencyVnd(invoice.totalAmount)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                      {formatDate(invoice.dueDate)}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${INVOICE_STATUS_BADGE_CLASSES[invoice.status]}`}
                      >
                        {invoice.status}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                      {invoice.paidAt ? formatDateTime(invoice.paidAt) : '—'}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => openInvoiceDetail(invoice, false)}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                        >
                          Details
                        </button>
                        {canMarkAsPaid(invoice.status) && (
                          <button
                            type="button"
                            onClick={() => openInvoiceDetail(invoice, true)}
                            className="rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-700"
                          >
                            Mark Paid
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        isOpen={isBillingModalOpen}
        title="Run Monthly Billing"
        subtitle="Generate invoices idempotently for active contracts with meter readings."
        maxWidthClass="max-w-lg"
        onClose={closeBillingModal}
      >
        <form
          onSubmit={(event) => void handleRunBilling(event)}
          className="space-y-4"
        >
          {billingFormError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
            >
              {billingFormError}
            </div>
          )}

          <div className="rounded-lg border border-indigo-100 bg-indigo-50/60 px-3.5 py-2.5 text-xs text-indigo-800">
            Re-running billing for the same month is safe: existing invoices are
            preserved and counted under <span className="font-semibold">skippedCount</span>.
          </div>

          <div>
            <label
              htmlFor="billing-run-month"
              className="block text-sm font-medium text-slate-700"
            >
              Billing Month <span className="text-rose-500">*</span>
            </label>
            <input
              id="billing-run-month"
              type="month"
              required
              value={billingForm.billingMonth}
              onChange={(event) =>
                setBillingForm((prev) => ({
                  ...prev,
                  billingMonth: event.target.value,
                }))
              }
              disabled={isRunningBilling}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          <div>
            <label
              htmlFor="billing-run-building"
              className="block text-sm font-medium text-slate-700"
            >
              Building (optional)
            </label>
            <select
              id="billing-run-building"
              value={billingForm.buildingId}
              onChange={(event) =>
                setBillingForm((prev) => ({
                  ...prev,
                  buildingId: event.target.value,
                }))
              }
              disabled={isRunningBilling}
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

          <div>
            <label
              htmlFor="billing-run-service-fee"
              className="block text-sm font-medium text-slate-700"
            >
              Service Fee in VND (optional)
            </label>
            <input
              id="billing-run-service-fee"
              type="number"
              min="0"
              step="0.01"
              value={billingForm.serviceFee}
              onChange={(event) =>
                setBillingForm((prev) => ({
                  ...prev,
                  serviceFee: event.target.value,
                }))
              }
              disabled={isRunningBilling}
              placeholder="Leave blank to use default service fee"
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={closeBillingModal}
              disabled={isRunningBilling}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isRunningBilling}
              className="inline-flex items-center justify-center rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isRunningBilling ? 'Running Billing...' : 'Trigger Billing Run'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={selectedInvoice !== null}
        title={
          selectedInvoice
            ? `Invoice · Room ${selectedInvoice.room.code} (${selectedInvoice.billingMonth})`
            : 'Invoice Details'
        }
        subtitle={
          selectedInvoice
            ? `${selectedInvoice.room.building.name} · ${selectedInvoice.contract.tenant.fullName}`
            : undefined
        }
        maxWidthClass="max-w-2xl"
        onClose={closeInvoiceDetail}
      >
        {selectedInvoice && (
          <div className="space-y-6">
            <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm sm:grid-cols-2">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                  Tenant
                </p>
                <p className="mt-0.5 font-medium text-slate-900">
                  {selectedInvoice.contract.tenant.fullName}
                </p>
                <p className="text-xs text-slate-500">
                  {selectedInvoice.contract.tenant.email}
                </p>
              </div>
              <div className="flex flex-col sm:items-end">
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                  Status
                </p>
                <span
                  className={`mt-1 inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${INVOICE_STATUS_BADGE_CLASSES[selectedInvoice.status]}`}
                >
                  {selectedInvoice.status}
                </span>
              </div>
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                  Room / Building
                </p>
                <p className="mt-0.5 font-medium text-slate-900">
                  Room {selectedInvoice.room.code} (Floor{' '}
                  {selectedInvoice.room.floor})
                </p>
                <p className="text-xs text-slate-500">
                  {selectedInvoice.room.building.name}
                </p>
              </div>
              <div className="sm:text-right">
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                  Dates
                </p>
                <p className="mt-0.5 text-xs text-slate-700">
                  Due: <span className="font-medium">{formatDate(selectedInvoice.dueDate)}</span>
                </p>
                <p className="text-xs text-slate-500">
                  Paid:{' '}
                  {selectedInvoice.paidAt
                    ? formatDateTime(selectedInvoice.paidAt)
                    : 'Not paid yet'}
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h3 className="text-sm font-semibold text-slate-900">
                Fee Breakdown
              </h3>
              <dl className="mt-3 space-y-2 text-sm">
                <div className="flex items-center justify-between text-slate-700">
                  <dt>Monthly Rent</dt>
                  <dd className="font-medium">
                    {formatCurrencyVnd(selectedInvoice.rentAmount)}
                  </dd>
                </div>
                <div className="flex items-center justify-between text-slate-700">
                  <dt>Electricity</dt>
                  <dd className="font-medium">
                    {formatCurrencyVnd(selectedInvoice.electricAmount)}
                  </dd>
                </div>
                <div className="flex items-center justify-between text-slate-700">
                  <dt>Water</dt>
                  <dd className="font-medium">
                    {formatCurrencyVnd(selectedInvoice.waterAmount)}
                  </dd>
                </div>
                <div className="flex items-center justify-between text-slate-700">
                  <dt>Service Fee</dt>
                  <dd className="font-medium">
                    {formatCurrencyVnd(selectedInvoice.serviceFee)}
                  </dd>
                </div>
                <div className="flex items-center justify-between border-t border-slate-200 pt-2.5 text-base font-bold text-slate-900">
                  <dt>Total Amount</dt>
                  <dd>{formatCurrencyVnd(selectedInvoice.totalAmount)}</dd>
                </div>
              </dl>
            </div>

            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
              <h3 className="text-sm font-semibold text-slate-900">
                Payment Proofs
              </h3>
              <AttachmentList
                ownerType="PAYMENT_PROOF"
                ownerId={selectedInvoice.id}
                refreshKey={proofsRefreshKey}
                emptyMessage="No payment proof attachments uploaded for this invoice yet."
              />
              <div className="border-t border-slate-100 pt-3">
                <PresignedFileUpload
                  ownerType="PAYMENT_PROOF"
                  ownerId={selectedInvoice.id}
                  label="Upload payment proof"
                  description="Attach bank transfer receipt (JPG, PNG, PDF, max 10 MB)."
                  disabled={selectedInvoice.status === 'CANCELLED'}
                  onUploaded={() => setProofsRefreshKey((prev) => prev + 1)}
                />
              </div>
            </div>

            {canMarkAsPaid(selectedInvoice.status) && (
              <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/50 p-4">
                <div>
                  <h3 className="text-sm font-semibold text-emerald-950">
                    Mark Invoice as Paid
                  </h3>
                  <p className="text-xs text-emerald-800/80">
                    Optionally specify when payment was received. Leave empty to
                    use the current time.
                  </p>
                </div>

                {markPaidError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700"
                  >
                    {markPaidError}
                  </div>
                )}

                <div>
                  <label
                    htmlFor="invoice-paid-at"
                    className="block text-xs font-medium text-emerald-950"
                  >
                    Payment Date & Time (optional)
                  </label>
                  <input
                    id="invoice-paid-at"
                    type="datetime-local"
                    value={paidAtInput}
                    onChange={(event) => setPaidAtInput(event.target.value)}
                    disabled={isMarkingPaid}
                    className="mt-1 block w-full rounded-lg border border-emerald-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 sm:max-w-xs"
                  />
                </div>

                {isConfirmingPayment ? (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <span className="text-xs font-medium text-emerald-900">
                      Confirm marking{' '}
                      {formatCurrencyVnd(selectedInvoice.totalAmount)} as PAID?
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleConfirmMarkPaid()}
                      disabled={isMarkingPaid}
                      className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {isMarkingPaid ? 'Updating...' : 'Confirm Payment'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIsConfirmingPayment(false);
                        setMarkPaidError(null);
                      }}
                      disabled={isMarkingPaid}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setIsConfirmingPayment(true)}
                    className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-emerald-700"
                  >
                    Mark as Paid
                  </button>
                )}
              </div>
            )}

            <div className="flex justify-end border-t border-slate-200 pt-4">
              <button
                type="button"
                onClick={closeInvoiceDetail}
                disabled={isMarkingPaid}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
