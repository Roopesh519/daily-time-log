'use client';

import type { ApiErrorBody } from '@/types/ai';

export class ApiClientError extends Error {
  constructor(message: string, public status: number, public code?: string, public needsReauth = false) {
    super(message);
  }
}

export function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** JSON fetch helper for the AI/calendar API routes with typed errors. */
export async function apiFetch<T>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: init?.method ?? 'GET',
      headers: init?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiClientError('Network error. Check your connection and try again.', 0, 'NETWORK');
  }
  const data = (await response.json().catch(() => ({}))) as T & Partial<ApiErrorBody>;
  if (!response.ok) {
    const needsReauth = Boolean(data.needsReauth) || data.code === 'NOT_CONNECTED';
    throw new ApiClientError(data.error || `Request failed (${response.status})`, response.status, data.code, needsReauth);
  }
  return data;
}
