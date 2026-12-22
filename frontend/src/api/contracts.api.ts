import { apiClient } from './client';
import type { Contract, ContractStatus } from '../types/models';
import { buildQueryString } from '../utils/format';

export interface QueryContractsParams {
  buildingId?: string;
  roomId?: string;
  tenantId?: string;
  status?: ContractStatus;
}

export interface CreateContractRequest {
  roomId: string;
  tenantId: string;
  startDate: string;
  endDate: string;
  depositAmount: number;
  monthlyRent: number;
}

export interface UpdateContractRequest {
  endDate?: string;
  depositAmount?: number;
  monthlyRent?: number;
}

export interface DeleteContractResponse {
  id: string;
  deleted: boolean;
}

export function listContracts(
  params: QueryContractsParams = {},
): Promise<Contract[]> {
  const query = buildQueryString({
    buildingId: params.buildingId,
    roomId: params.roomId,
    tenantId: params.tenantId,
    status: params.status,
  });
  return apiClient.get<Contract[]>(`/contracts${query}`);
}

export function getContract(id: string): Promise<Contract> {
  return apiClient.get<Contract>(`/contracts/${id}`);
}

export function createContract(
  payload: CreateContractRequest,
): Promise<Contract> {
  return apiClient.post<Contract>('/contracts', payload);
}

export function updateContract(
  id: string,
  payload: UpdateContractRequest,
): Promise<Contract> {
  return apiClient.patch<Contract>(`/contracts/${id}`, payload);
}

export function terminateContract(id: string): Promise<Contract> {
  return apiClient.post<Contract>(`/contracts/${id}/terminate`);
}

export function deleteContract(id: string): Promise<DeleteContractResponse> {
  return apiClient.delete<DeleteContractResponse>(`/contracts/${id}`);
}
