import apiClient from './client';

/** User and capabilities types (match backend MeResponse) */
export interface Capability {
  value: string;
}

export interface User {
  id: number;
  username: string;
  email: string;
  role: 'lettura' | 'operatore' | 'admin';
  capabilities: Capability[];
  is_active: boolean;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  access_token: string;
  token_type: 'bearer';
  expires_in: number;
}

export interface MeResponse {
  id: number;
  username: string;
  email: string;
  role: 'lettura' | 'operatore' | 'admin';
  capabilities: string[];
  is_active: boolean;
}

export interface RefreshResponse {
  access_token: string;
  token_type: 'bearer';
  expires_in: number;
}

/** Login with username/password */
export async function login(credentials: LoginRequest): Promise<LoginResponse> {
  const response = await apiClient.post<LoginResponse>('/auth/login', credentials);
  return response.data;
}

/** Timeout della verifica di sessione: con un backend lento l'avvio non resta bloccato 30 s (D14). */
export const ME_TIMEOUT_MS = 10000;

/** Get current user info and capabilities */
export async function me(): Promise<MeResponse> {
  const response = await apiClient.get<MeResponse>('/auth/me', { timeout: ME_TIMEOUT_MS });
  return response.data;
}

/** Refresh access token (uses refresh_token cookie) */
export async function refresh(): Promise<RefreshResponse> {
  const response = await apiClient.post<RefreshResponse>('/auth/refresh');
  return response.data;
}

/** Logout current session */
export async function logout(): Promise<void> {
  await apiClient.post('/auth/logout');
}

/** Logout all sessions for current user */
export async function logoutAll(): Promise<void> {
  await apiClient.post('/auth/logout-all');
}

/** Health check */
export async function health(): Promise<{ status: string }> {
  const response = await apiClient.get('/health');
  return response.data;
}

/** Readiness check */
export async function ready(): Promise<{ db: boolean; ocr: boolean }> {
  const response = await apiClient.get('/ready');
  return response.data;
}