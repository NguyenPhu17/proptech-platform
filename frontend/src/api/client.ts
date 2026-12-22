export const AUTH_TOKEN_STORAGE_KEY = 'proptech_access_token';

interface NestErrorPayload {
  statusCode?: number;
  message?: string | string[];
  error?: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly error?: string;
  readonly details: string[];

  constructor(
    status: number,
    message: string,
    options?: { error?: string; details?: string[] },
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.error = options?.error;
    this.details = options?.details ?? [];
  }
}

export interface RequestOptions extends Omit<RequestInit, 'body' | 'method'> {
  body?: unknown;
  skipAuth?: boolean;
}

type UnauthorizedHandler = () => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(
  handler: UnauthorizedHandler | null,
): void {
  unauthorizedHandler = handler;
}

export function getStoredToken(): string | null {
  try {
    return window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string): void {
  try {
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
  } catch {
    // Ignore storage quota or privacy mode errors
  }
}

export function clearStoredToken(): void {
  try {
    window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage access errors
  }
}

function getApiBaseUrl(): string {
  const configured = import.meta.env.VITE_API_BASE_URL?.trim();
  const baseUrl = configured && configured.length > 0 ? configured : '/api';
  return baseUrl.replace(/\/+$/, '');
}

function buildUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${getApiBaseUrl()}${normalizedPath}`;
}

async function parseErrorResponse(response: Response): Promise<ApiError> {
  const fallbackMessage =
    response.statusText || `Request failed with status ${response.status}`;

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    try {
      const text = (await response.text()).trim();
      return new ApiError(response.status, text || fallbackMessage);
    } catch {
      return new ApiError(response.status, fallbackMessage);
    }
  }

  try {
    const payload = (await response.json()) as NestErrorPayload;
    const rawMessage = payload.message;
    const details = Array.isArray(rawMessage)
      ? rawMessage.filter((item): item is string => typeof item === 'string')
      : [];
    const message =
      details.length > 0
        ? details.join(', ')
        : typeof rawMessage === 'string' && rawMessage.trim().length > 0
          ? rawMessage
          : payload.error || fallbackMessage;

    return new ApiError(response.status, message, {
      error: payload.error,
      details,
    });
  } catch {
    return new ApiError(response.status, fallbackMessage);
  }
}

async function request<T>(
  method: string,
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const { body, headers: customHeaders, skipAuth = false, ...rest } = options;
  const headers = new Headers(customHeaders);

  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }

  if (!skipAuth) {
    const token = getStoredToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }

  let requestBody: BodyInit | undefined;
  if (body !== undefined) {
    if (body instanceof FormData) {
      requestBody = body;
    } else {
      if (!headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      requestBody = JSON.stringify(body);
    }
  }

  let response: Response;
  try {
    response = await fetch(buildUrl(path), {
      ...rest,
      method,
      headers,
      body: requestBody,
    });
  } catch {
    throw new ApiError(
      0,
      'Unable to connect to the server. Please check your connection and try again.',
    );
  }

  if (!response.ok) {
    const apiError = await parseErrorResponse(response);
    if (response.status === 401 && !skipAuth && unauthorizedHandler) {
      unauthorizedHandler();
    }
    throw apiError;
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new ApiError(
      response.status,
      `Unexpected response format from server (expected JSON, received ${contentType || 'unknown'}).`,
    );
  }

  const text = await response.text();
  if (!text.trim()) {
    return undefined as T;
  }

  return JSON.parse(text) as T;
}

export const apiClient = {
  get<T>(path: string, options?: Omit<RequestOptions, 'body'>): Promise<T> {
    return request<T>('GET', path, options);
  },
  post<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return request<T>('POST', path, { ...options, body });
  },
  patch<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return request<T>('PATCH', path, { ...options, body });
  },
  put<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return request<T>('PUT', path, { ...options, body });
  },
  delete<T>(path: string, options?: RequestOptions): Promise<T> {
    return request<T>('DELETE', path, options);
  },
};
