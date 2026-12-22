export type UserRole = 'OWNER' | 'MANAGER' | 'TENANT';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  telegramChatId: string | null;
  role: UserRole;
  isActive: boolean;
  createdAt: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginResponse {
  accessToken: string;
  user: AuthUser;
}
