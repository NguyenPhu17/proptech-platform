import { useCallback, useEffect, useMemo, useState } from 'react';
import { listInvoices } from '../../api/invoices.api';
import { listMeterReadings } from '../../api/meter-readings.api';
import { AttachmentList } from '../../components/files/AttachmentList';
import { PresignedFileUpload } from '../../components/files/PresignedFileUpload';
import { Modal } from '../../components/ui/Modal';
import type { Invoice, InvoiceStatus, MeterReading } from '../../types/models';
import {
  formatCurrencyVnd,
  formatDate,
  formatDateTime,
  formatNumber,
  getErrorMessage,
  toValidBillingMonth,
} from '../../utils/format';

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

function toSafeNumber(value: string | number): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

export function TenantInvoicesPage() {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [invoiceMonthFilter, setInvoiceMonthFilter] = useState('');
  const [invoiceStatusFilter, setInvoiceStatusFilter] = useState<
    InvoiceStatus | ''
  >('');
  const [isLoadingInvoices, setIsLoadingInvoices] = useState(true);
  const [invoicesError, setInvoicesError] = useState<string | null>(null);

  const [meterReadings, setMeterReadings] = useState<MeterReading[]>([]);
  const [meterMonthFilter, setMeterMonthFilter] = useState('');
  const [isLoadingMeters, setIsLoadingMeters] = useState(true);
  const [metersError, setMetersError] = useState<string | null>(null);

  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [proofsRefreshKey, setProofsRefreshKey] = useState(0);

  const invoiceMonthQuery = toValidBillingMonth(invoiceMonthFilter);
  const meterMonthQuery = toValidBillingMonth(meterMonthFilter);

  const loadInvoices = useCallback(async () => {
    setIsLoadingInvoices(true);
    setInvoicesError(null);
    try {
      const data = await listInvoices({
        billingMonth: invoiceMonthQuery,
        status: invoiceStatusFilter || undefined,
      });
      setInvoices(data);
    } catch (error) {
      setInvoicesError(getErrorMessage(error, 'Failed to load your invoices.'));
    } finally {
      setIsLoadingInvoices(false);
    }
  }, [invoiceMonthQuery, invoiceStatusFilter]);

  const loadMeterReadings = useCallback(async () => {
    setIsLoadingMeters(true);
    setMetersError(null);
    try {
      const data = await listMeterReadings({
        billingMonth: meterMonthQuery,
      });
      setMeterReadings(data);
    } catch (error) {
      setMetersError(
        getErrorMessage(error, 'Failed to load meter reading history.'),
      );
    } finally {
      setIsLoadingMeters(false);
    }
  }, [meterMonthQuery]);

  useEffect(() => {
    void loadInvoices();
  }, [loadInvoices]);

  useEffect(() => {
    void loadMeterReadings();
  }, [loadMeterReadings]);

  const summary = useMemo(() => {
    let outstanding = 0;
    let paid = 0;
    let overdueCount = 0;

    for (const invoice of invoices) {
      const amount = toSafeNumber(invoice.totalAmount);
      if (invoice.status === 'PENDING') {
        outstanding += amount;
      } else if (invoice.status === 'OVERDUE') {
        outstanding += amount;
        overdueCount += 1;
      } else if (invoice.status === 'PAID') {
        paid += amount;
      }
    }

    return {
      count: invoices.length,
      outstanding,
      paid,
      overdueCount,
    };
  }, [invoices]);

  const openInvoiceDetail = (invoice: Invoice) => {
    setSelectedInvoice(invoice);
    setProofsRefreshKey((prev) => prev + 1);
  };

  const closeInvoiceDetail = () => {
    setSelectedInvoice(null);
  };

  const hasInvoiceFilters = Boolean(invoiceMonthFilter || invoiceStatusFilter);

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">
          My Invoices & Meter Readings
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Review monthly billing breakdowns, upload payment proofs, and track
          your room electricity and water usage.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Invoices Shown
          </p>
          <p className="mt-1 text-2xl font-semibold text-slate-900">
            {summary.count}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-amber-600">
            Outstanding
          </p>
          <p className="mt-1 text-2xl font-semibold text-slate-900">
            {formatCurrencyVnd(summary.outstanding)}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-emerald-600">
            Total Paid
          </p>
          <p className="mt-1 text-2xl font-semibold text-slate-900">
            {formatCurrencyVnd(summary.paid)}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-rose-600">
            Overdue Invoices
          </p>
          <p className="mt-1 text-2xl font-semibold text-slate-900">
            {summary.overdueCount}
          </p>
        </div>
      </div>

      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">My Invoices</h2>
            <p className="text-xs text-slate-500">
              Select an invoice to view the complete breakdown and upload
              payment proof images.
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-2.5">
            <div>
              <label
                htmlFor="tenant-invoice-month"
                className="mb-1 block text-xs font-medium text-slate-600"
              >
                Billing Month
              </label>
              <input
                id="tenant-invoice-month"
                type="month"
                value={invoiceMonthFilter}
                onChange={(event) => setInvoiceMonthFilter(event.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            <div>
              <label
                htmlFor="tenant-invoice-status"
                className="mb-1 block text-xs font-medium text-slate-600"
              >
                Status
              </label>
              <select
                id="tenant-invoice-status"
                value={invoiceStatusFilter}
                onChange={(event) =>
                  setInvoiceStatusFilter(
                    event.target.value as InvoiceStatus | '',
                  )
                }
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              >
                <option value="">All statuses</option>
                {INVOICE_STATUS_OPTIONS.map((status) => (
                  <option key={status} value={status}>
                    {status}
                  </option>
                ))}
              </select>
            </div>

            {hasInvoiceFilters && (
              <button
                type="button"
                onClick={() => {
                  setInvoiceMonthFilter('');
                  setInvoiceStatusFilter('');
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {invoicesError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
          >
            {invoicesError}
          </div>
        )}

        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          {isLoadingInvoices ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500">
              <span className="h-5 w-5 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
              <span>Loading invoices...</span>
            </div>
          ) : invoices.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-slate-700">
                No invoices found.
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {hasInvoiceFilters
                  ? 'Try clearing your invoice filters.'
                  : 'Your monthly invoices will appear here once generated.'}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Month</th>
                    <th className="px-4 py-3">Room</th>
                    <th className="px-4 py-3 text-right">Rent</th>
                    <th className="px-4 py-3 text-right">Electricity</th>
                    <th className="px-4 py-3 text-right">Water</th>
                    <th className="px-4 py-3 text-right">Service</th>
                    <th className="px-4 py-3 text-right">Total</th>
                    <th className="px-4 py-3">Due Date</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Paid At</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white">
                  {invoices.map((invoice) => (
                    <tr key={invoice.id} className="hover:bg-slate-50/70">
                      <td className="whitespace-nowrap px-4 py-3 font-medium text-slate-900">
                        {invoice.billingMonth}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <p className="font-medium text-slate-900">
                          {invoice.room.code}
                        </p>
                        <p className="text-xs text-slate-500">
                          {invoice.room.building.name}
                        </p>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right text-slate-700">
                        {formatCurrencyVnd(invoice.rentAmount)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right text-slate-700">
                        {formatCurrencyVnd(invoice.electricAmount)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right text-slate-700">
                        {formatCurrencyVnd(invoice.waterAmount)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right text-slate-700">
                        {formatCurrencyVnd(invoice.serviceFee)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right font-semibold text-slate-900">
                        {formatCurrencyVnd(invoice.totalAmount)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                        {formatDate(invoice.dueDate)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${INVOICE_STATUS_BADGE_CLASSES[invoice.status]}`}
                        >
                          {invoice.status}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                        {invoice.paidAt ? formatDateTime(invoice.paidAt) : '—'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => openInvoiceDetail(invoice)}
                          className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-medium text-indigo-700 transition hover:bg-indigo-100"
                        >
                          Details / Proof
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Meter Reading History
            </h2>
            <p className="text-xs text-slate-500">
              Monthly electricity (kWh) and water (m³) readings recorded for
              your leased room.
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-2.5">
            <div>
              <label
                htmlFor="tenant-meter-month"
                className="mb-1 block text-xs font-medium text-slate-600"
              >
                Billing Month
              </label>
              <input
                id="tenant-meter-month"
                type="month"
                value={meterMonthFilter}
                onChange={(event) => setMeterMonthFilter(event.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-800 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
              />
            </div>

            {meterMonthFilter && (
              <button
                type="button"
                onClick={() => setMeterMonthFilter('')}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {metersError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
          >
            {metersError}
          </div>
        )}

        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          {isLoadingMeters ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500">
              <span className="h-5 w-5 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent" />
              <span>Loading meter readings...</span>
            </div>
          ) : meterReadings.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-slate-700">
                No meter readings found.
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {meterMonthFilter
                  ? 'No readings were recorded for the selected month.'
                  : 'Monthly electricity and water readings will appear here once recorded.'}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Month</th>
                    <th className="px-4 py-3">Room</th>
                    <th className="px-4 py-3">Electricity (kWh)</th>
                    <th className="px-4 py-3 text-right">Electric Usage</th>
                    <th className="px-4 py-3">Water (m³)</th>
                    <th className="px-4 py-3 text-right">Water Usage</th>
                    <th className="px-4 py-3">Recorded</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white">
                  {meterReadings.map((reading) => {
                    const electricUsage =
                      toSafeNumber(reading.electricCurr) -
                      toSafeNumber(reading.electricPrev);
                    const waterUsage =
                      toSafeNumber(reading.waterCurr) -
                      toSafeNumber(reading.waterPrev);

                    return (
                      <tr key={reading.id} className="hover:bg-slate-50/70">
                        <td className="whitespace-nowrap px-4 py-3 font-medium text-slate-900">
                          {reading.billingMonth}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 font-medium text-slate-900">
                          {reading.room.code}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-slate-700">
                          {formatNumber(reading.electricPrev)} →{' '}
                          <span className="font-medium text-slate-900">
                            {formatNumber(reading.electricCurr)}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right font-semibold text-amber-700">
                          {formatNumber(electricUsage)} kWh
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-slate-700">
                          {formatNumber(reading.waterPrev)} →{' '}
                          <span className="font-medium text-slate-900">
                            {formatNumber(reading.waterCurr)}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right font-semibold text-sky-700">
                          {formatNumber(waterUsage)} m³
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                          <p>{formatDateTime(reading.recordedAt)}</p>
                          <p className="text-slate-500">
                            by {reading.recorder.fullName}
                          </p>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <Modal
        isOpen={selectedInvoice !== null}
        title={
          selectedInvoice
            ? `Invoice ${selectedInvoice.billingMonth} — ${selectedInvoice.room.code}`
            : 'Invoice Details'
        }
        subtitle={selectedInvoice?.room.building.name}
        maxWidthClass="max-w-2xl"
        onClose={closeInvoiceDetail}
      >
        {selectedInvoice && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${INVOICE_STATUS_BADGE_CLASSES[selectedInvoice.status]}`}
              >
                {selectedInvoice.status}
              </span>
              <p className="text-xs text-slate-500">
                Due {formatDate(selectedInvoice.dueDate)}
                {selectedInvoice.paidAt
                  ? ` · Paid ${formatDateTime(selectedInvoice.paidAt)}`
                  : ''}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Fee Breakdown
              </h3>
              <dl className="mt-3 space-y-2 text-sm">
                <div className="flex items-center justify-between">
                  <dt className="text-slate-600">Room Rent</dt>
                  <dd className="font-medium text-slate-900">
                    {formatCurrencyVnd(selectedInvoice.rentAmount)}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-slate-600">Electricity</dt>
                  <dd className="font-medium text-slate-900">
                    {formatCurrencyVnd(selectedInvoice.electricAmount)}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-slate-600">Water</dt>
                  <dd className="font-medium text-slate-900">
                    {formatCurrencyVnd(selectedInvoice.waterAmount)}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-slate-600">Service Fee</dt>
                  <dd className="font-medium text-slate-900">
                    {formatCurrencyVnd(selectedInvoice.serviceFee)}
                  </dd>
                </div>
                <div className="flex items-center justify-between border-t border-slate-200 pt-2.5 text-base font-semibold">
                  <dt className="text-slate-900">Total Amount</dt>
                  <dd className="text-indigo-700">
                    {formatCurrencyVnd(selectedInvoice.totalAmount)}
                  </dd>
                </div>
              </dl>
            </div>

            <div className="space-y-3 border-t border-slate-200 pt-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Payment Proof Documents
                </h3>
                <p className="text-xs text-slate-500">
                  Upload bank transfer receipts or payment confirmation images
                  so your manager can verify payment.
                </p>
              </div>

              <PresignedFileUpload
                ownerType="PAYMENT_PROOF"
                ownerId={selectedInvoice.id}
                label="Upload payment proof"
                description="Allowed formats: JPG, PNG, PDF (max 10 MB)."
                disabled={selectedInvoice.status === 'CANCELLED'}
                onUploaded={() => setProofsRefreshKey((prev) => prev + 1)}
              />

              <AttachmentList
                ownerType="PAYMENT_PROOF"
                ownerId={selectedInvoice.id}
                refreshKey={proofsRefreshKey}
                emptyMessage="No payment proof files uploaded yet."
              />
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
