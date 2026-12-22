import { apiClient } from './client';
import type { Room, RoomStatus } from '../types/models';
import { buildQueryString } from '../utils/format';

export interface QueryRoomsParams {
  buildingId?: string;
  status?: RoomStatus;
}

export interface CreateRoomRequest {
  buildingId: string;
  code: string;
  floor: number;
  areaSqm: number;
  baseRent: number;
  status?: RoomStatus;
}

export interface UpdateRoomRequest {
  code?: string;
  floor?: number;
  areaSqm?: number;
  baseRent?: number;
  status?: RoomStatus;
}

export interface DeleteRoomResponse {
  id: string;
  deleted: boolean;
}

export function listRooms(params: QueryRoomsParams = {}): Promise<Room[]> {
  const query = buildQueryString({
    buildingId: params.buildingId,
    status: params.status,
  });
  return apiClient.get<Room[]>(`/rooms${query}`);
}

export function getRoom(id: string): Promise<Room> {
  return apiClient.get<Room>(`/rooms/${id}`);
}

export function createRoom(payload: CreateRoomRequest): Promise<Room> {
  return apiClient.post<Room>('/rooms', payload);
}

export function updateRoom(
  id: string,
  payload: UpdateRoomRequest,
): Promise<Room> {
  return apiClient.patch<Room>(`/rooms/${id}`, payload);
}

export function deleteRoom(id: string): Promise<DeleteRoomResponse> {
  return apiClient.delete<DeleteRoomResponse>(`/rooms/${id}`);
}
