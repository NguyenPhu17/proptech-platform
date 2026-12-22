import { apiClient } from './client';
import type { Invoice, InvoiceStatus } from '../types/models';
import { buildQueryString } from '../utils/format';

export interface QueryInvoicesParams {
  buildingId?: string;
  roomId?: string;
  contractId?: string;
  billingMonth?: string;
  status?: InvoiceStatus;
}

export interface MarkInvoicePaidRequest {
  paidAt?: string;
}

export interface RunBillingRequest {
  billingMonth: string;
  buildingId?: string;
  serviceFee?: number;
}

export interface RunBillingResponse {
  jobId: string;
  billingMonth: string;
  status: 'COMPLETED' | 'QUEUED';
  buildingId: string | null;
  serviceFee: number;
  createdCount?: number;
  skippedCount?: number;
  failedCount?: number;
  durationMs?: number;
}

export function listInvoices(
  query: QueryInvoicesParams = {},
): Promise<Invoice[]> {
  const qs = buildQueryString({
    buildingId: query.buildingId,
    roomId: query.roomId,
    contractId: query.contractId,
    billingMonth: query.billingMonth,
    status: query.status,
  });
  return apiClient.get<Invoice[]>(`/invoices${qs}`);
}

export function getInvoice(id: string): Promise<Invoice> {
  return apiClient.get<Invoice>(`/invoices/${id}`);
}

export function markInvoicePaid(
  id: string,
  payload?: MarkInvoicePaidRequest,
): Promise<Invoice> {
  const body: MarkInvoicePaidRequest = {};
  if (payload?.paidAt !== undefined && payload.paidAt.trim().length > 0) {
    body.paidAt = payload.paidAt.trim();
  }
  return apiClient.patch<Invoice>(`/invoices/${id}/mark-paid`, body);
}

export function runBilling(
  payload: RunBillingRequest,
): Promise<RunBillingResponse> {
  const body: RunBillingRequest = {
    billingMonth: payload.billingMonth,
  };
  if (
    payload.buildingId !== undefined &&
    payload.buildingId.trim().length > 0
  ) {
    body.buildingId = payload.buildingId.trim();
  }
  if (payload.serviceFee !== undefined) {
    body.serviceFee = payload.serviceFee;
  }
  return apiClient.post<RunBillingResponse>('/billing/run', body);
}
