import type { AuthUser, LoginRequest, LoginResponse } from '../types/auth';
import { apiClient } from './client';

export function login(payload: LoginRequest): Promise<LoginResponse> {
  return apiClient.post<LoginResponse>('/auth/login', payload, {
    skipAuth: true,
  });
}

export function getMe(): Promise<AuthUser> {
  return apiClient.get<AuthUser>('/auth/me');
}
