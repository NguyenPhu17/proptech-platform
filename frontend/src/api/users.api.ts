import { apiClient } from './client';
import type { AuthUser, UserRole } from '../types/auth';

export interface CreateUserRequest {
  email: string;
  password: string;
  fullName: string;
  role: UserRole;
  phone?: string | null;
  telegramChatId?: string | null;
}

export interface UpdateUserRequest {
  fullName?: string;
  phone?: string | null;
  telegramChatId?: string | null;
  isActive?: boolean;
  password?: string;
}

export function listUsers(): Promise<AuthUser[]> {
  return apiClient.get<AuthUser[]>('/users');
}

export function getUser(id: string): Promise<AuthUser> {
  return apiClient.get<AuthUser>(`/users/${id}`);
}

export function createUser(payload: CreateUserRequest): Promise<AuthUser> {
  return apiClient.post<AuthUser>('/users', payload);
}

export function updateUser(
  id: string,
  payload: UpdateUserRequest,
): Promise<AuthUser> {
  return apiClient.patch<AuthUser>(`/users/${id}`, payload);
}

export function deleteUser(id: string): Promise<AuthUser> {
  return apiClient.delete<AuthUser>(`/users/${id}`);
}
