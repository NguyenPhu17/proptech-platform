import { apiClient } from './client';
import type { AuthUser } from '../types/auth';
import type { Building, BuildingDetail } from '../types/models';

export interface CreateBuildingRequest {
  name: string;
  address: string;
  electricityUnitPrice: number;
  waterUnitPrice: number;
}

export interface UpdateBuildingRequest {
  name?: string;
  address?: string;
  electricityUnitPrice?: number;
  waterUnitPrice?: number;
}

export interface DeleteBuildingResponse {
  id: string;
  deleted: boolean;
}

export interface AssignManagerResponse {
  buildingId: string;
  managerId: string;
  manager: AuthUser;
}

export interface UnassignManagerResponse {
  buildingId: string;
  managerId: string;
  deleted: boolean;
}

export function listBuildings(): Promise<Building[]> {
  return apiClient.get<Building[]>('/buildings');
}

export function getBuilding(id: string): Promise<BuildingDetail> {
  return apiClient.get<BuildingDetail>(`/buildings/${id}`);
}

export function createBuilding(
  payload: CreateBuildingRequest,
): Promise<Building> {
  return apiClient.post<Building>('/buildings', payload);
}

export function updateBuilding(
  id: string,
  payload: UpdateBuildingRequest,
): Promise<Building> {
  return apiClient.patch<Building>(`/buildings/${id}`, payload);
}

export function deleteBuilding(id: string): Promise<DeleteBuildingResponse> {
  return apiClient.delete<DeleteBuildingResponse>(`/buildings/${id}`);
}

export function listBuildingManagers(buildingId: string): Promise<AuthUser[]> {
  return apiClient.get<AuthUser[]>(`/buildings/${buildingId}/managers`);
}

export function assignBuildingManager(
  buildingId: string,
  managerId: string,
): Promise<AssignManagerResponse> {
  return apiClient.post<AssignManagerResponse>(
    `/buildings/${buildingId}/managers`,
    { managerId },
  );
}

export function unassignBuildingManager(
  buildingId: string,
  managerId: string,
): Promise<UnassignManagerResponse> {
  return apiClient.delete<UnassignManagerResponse>(
    `/buildings/${buildingId}/managers/${managerId}`,
  );
}
