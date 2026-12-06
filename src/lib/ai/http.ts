/**
 * Shared helpers for AI and calendar API routes: authentication, rate
 * limiting, body validation and consistent error responses.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { ZodError, type ZodType } from 'zod';
import { authOptions } from '@/lib/auth';
import { CalendarApiError, CalendarAuthError } from '@/lib/calendar/google-calendar';
import { AiServiceError } from './gemini';
import { AiInputError } from './errors';
import { ActionError } from './actions';
import { checkAiRateLimit } from './rate-limit';
import type { ApiErrorBody } from '@/types/ai';

export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

export interface AuthedUser {
  id: string;
  name?: string;
}

export async function requireUser(): Promise<AuthedUser> {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) throw new HttpError(401, 'Unauthorized', 'UNAUTHORIZED');
  return { id: session.user.id, name: session.user.name ?? undefined };
}

export async function enforceAiRateLimit(userId: string): Promise<void> {
  const result = await checkAiRateLimit(userId);
  if (!result.ok) {
    const error = new HttpError(429, 'Too many AI requests. Please wait a moment and try again.', 'RATE_LIMITED');
    (error as HttpError & { retryAfterSeconds?: number }).retryAfterSeconds = result.retryAfterSeconds;
    throw error;
  }
}

export async function parseBody<T>(request: NextRequest, schema: ZodType<T>): Promise<T> {
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON.', 'INVALID_JSON');
  }
  return schema.parse(json);
}

export function errorResponse(error: unknown): NextResponse<ApiErrorBody> {
  if (error instanceof HttpError) {
    const retryAfterSeconds = (error as HttpError & { retryAfterSeconds?: number }).retryAfterSeconds;
    return NextResponse.json(
      { error: error.message, code: error.code, retryAfterSeconds },
      { status: error.status, headers: retryAfterSeconds ? { 'Retry-After': String(retryAfterSeconds) } : undefined }
    );
  }
  if (error instanceof ZodError) {
    const details = error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
    return NextResponse.json({ error: `Invalid request: ${details}`, code: 'INVALID_REQUEST' }, { status: 400 });
  }
  if (error instanceof CalendarAuthError) {
    return NextResponse.json(
      { error: error.message, code: error.code, needsReauth: error.code !== 'NOT_CONNECTED' },
      { status: error.code === 'NOT_CONNECTED' ? 400 : 401 }
    );
  }
  if (error instanceof CalendarApiError) {
    return NextResponse.json({ error: error.message, code: 'CALENDAR_ERROR' }, { status: error.status });
  }
  if (error instanceof AiServiceError) {
    return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
  }
  if (error instanceof AiInputError) {
    return NextResponse.json({ error: error.message, code: 'INVALID_REQUEST' }, { status: 400 });
  }
  if (error instanceof ActionError) {
    return NextResponse.json({ error: error.message, code: 'ACTION_ERROR' }, { status: error.status });
  }
  console.error('[api] unexpected error', error);
  return NextResponse.json({ error: 'Internal server error', code: 'INTERNAL' }, { status: 500 });
}
