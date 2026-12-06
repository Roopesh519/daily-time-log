/**
 * Server-only Google Calendar service shared by calendar sync and the AI
 * assistant.
 *
 * - OAuth tokens are read from the database (never from the client session).
 * - Refreshed access tokens are persisted automatically.
 * - Only the authenticated user's primary calendar is ever addressed.
 * - Updates use events.patch so attendees, recurrence, reminders, conference
 *   data and other fields that are not explicitly changed are preserved.
 */
import { google, calendar_v3 } from 'googleapis';
import mongoose from 'mongoose';
import connectDB from '@/lib/mongodb';
import User from '@/lib/models/User';
import { htmlToPlainText } from '@/lib/text';
import {
  addDaysToDate,
  isValidTimeZone,
  toLocalDate,
  toLocalDateTime,
  zonedLocalToUtc,
} from '@/lib/calendar/timezone';
import type { CalendarEventView, EventChanges, NewEventInput } from '@/types/ai';

const CALENDAR_ID = 'primary';
const WRITE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar',
];

export type CalendarAuthErrorCode = 'NOT_CONNECTED' | 'REAUTH_REQUIRED' | 'INSUFFICIENT_SCOPE';

export class CalendarAuthError extends Error {
  constructor(public code: CalendarAuthErrorCode, message: string) {
    super(message);
    this.name = 'CalendarAuthError';
  }
}

export class CalendarApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'CalendarApiError';
  }
}

const AUTH_MESSAGES: Record<CalendarAuthErrorCode, string> = {
  NOT_CONNECTED: 'Your Google account is not connected. Sign in with Google to use calendar features.',
  REAUTH_REQUIRED: 'Your Google access has expired or was revoked. Please sign in with Google again.',
  INSUFFICIENT_SCOPE:
    'Calendar edit permission has not been granted. Please sign out and sign in with Google again to allow event changes.',
};

interface StoredTokens {
  accessToken?: string;
  refreshToken?: string;
  expiryDate?: number;
  scope?: string;
}

/** Older sign-ins stored expires_at in seconds; normalise to milliseconds. */
function normaliseExpiry(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n < 1e12 ? n * 1000 : n;
}

async function loadTokens(userId: string): Promise<StoredTokens | null> {
  if (!mongoose.isValidObjectId(userId)) return null;
  await connectDB();

  const user = await User.findById(userId).select('googleAuthTokens').lean<{ googleAuthTokens?: StoredTokens }>();
  const stored = user?.googleAuthTokens;
  if (stored?.refreshToken || stored?.accessToken) {
    return { ...stored, expiryDate: normaliseExpiry(stored.expiryDate) };
  }

  // Fallback: tokens saved by the NextAuth MongoDB adapter.
  const db = mongoose.connection.db;
  if (!db) return null;
  const account = await db
    .collection('accounts')
    .findOne({ provider: 'google', userId: new mongoose.Types.ObjectId(userId) });
  if (!account?.access_token && !account?.refresh_token) return null;
  return {
    accessToken: account.access_token,
    refreshToken: account.refresh_token,
    expiryDate: normaliseExpiry(account.expires_at),
    scope: account.scope,
  };
}

async function persistRefreshedTokens(userId: string, tokens: { access_token?: string | null; refresh_token?: string | null; expiry_date?: number | null; scope?: string | null }) {
  const update: Record<string, unknown> = {};
  if (tokens.access_token) update['googleAuthTokens.accessToken'] = tokens.access_token;
  if (tokens.expiry_date) update['googleAuthTokens.expiryDate'] = tokens.expiry_date;
  if (tokens.refresh_token) update['googleAuthTokens.refreshToken'] = tokens.refresh_token;
  if (tokens.scope) update['googleAuthTokens.scope'] = tokens.scope;
  if (Object.keys(update).length === 0) return;
  try {
    await User.updateOne({ _id: userId }, { $set: update });
  } catch (error) {
    console.error('[google-calendar] Failed to persist refreshed tokens:', (error as Error).message);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface GoogleErrorShape {
  code?: number | string;
  status?: number;
  message?: string;
  errors?: { reason?: string }[];
  response?: { status?: number; data?: { error?: string | { errors?: { reason?: string }[]; message?: string } } };
}

/** Runs a Google API call with retries for rate limits and transient errors, mapping failures to typed errors. */
async function callGoogle<T>(fn: () => Promise<T>): Promise<T> {
  const maxAttempts = 3;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (raw) {
      const error = raw as GoogleErrorShape;
      const status = error.response?.status ?? error.status ?? (Number(error.code) || 0);
      const data = error.response?.data?.error;
      const reason =
        error.errors?.[0]?.reason ?? (typeof data === 'object' ? data?.errors?.[0]?.reason : undefined) ?? '';
      const message = error.message ?? '';

      if (data === 'invalid_grant' || /invalid_grant/i.test(message)) {
        throw new CalendarAuthError('REAUTH_REQUIRED', AUTH_MESSAGES.REAUTH_REQUIRED);
      }
      if (status === 401) {
        throw new CalendarAuthError('REAUTH_REQUIRED', AUTH_MESSAGES.REAUTH_REQUIRED);
      }
      if (status === 403 && (reason === 'insufficientPermissions' || /insufficient.*scope/i.test(message))) {
        throw new CalendarAuthError('INSUFFICIENT_SCOPE', AUTH_MESSAGES.INSUFFICIENT_SCOPE);
      }

      const rateLimited =
        status === 429 || (status === 403 && /rateLimitExceeded|userRateLimitExceeded/.test(reason));
      const transient = status >= 500 || status === 0;
      if ((rateLimited || transient) && attempt < maxAttempts) {
        await sleep(400 * 2 ** (attempt - 1) + Math.random() * 250);
        continue;
      }

      if (rateLimited) throw new CalendarApiError(429, 'Google Calendar rate limit reached. Please try again shortly.');
      if (status === 404 || status === 410) throw new CalendarApiError(404, 'The calendar event was not found or was deleted.');
      if (status === 400) throw new CalendarApiError(400, `Google Calendar rejected the request: ${message}`);
      if (status === 412) throw new CalendarApiError(409, 'The event was modified elsewhere. Please reload it and try again.');
      console.error('[google-calendar] API error', { status, reason, message });
      throw new CalendarApiError(status >= 400 ? status : 502, 'Google Calendar request failed. Please try again.');
    }
  }
}

/** Per-instance cache of each user's calendar time zone, to avoid repeated lookups. */
const timeZoneCache = new Map<string, { timeZone: string; expiresAt: number }>();

export interface ListEventsOptions {
  startDate: string; // YYYY-MM-DD, inclusive
  endDate?: string; // YYYY-MM-DD, inclusive (defaults to startDate)
  startTime?: string; // HH:mm, applied to startDate
  endTime?: string; // HH:mm, applied to endDate
  query?: string;
  maxResults?: number;
}

export class GoogleCalendarService {
  private constructor(
    private readonly calendar: calendar_v3.Calendar,
    private readonly grantedScope: string | undefined,
    public readonly timeZone: string,
  ) {}

  /**
   * Builds a calendar client for the given user. Throws CalendarAuthError when
   * Google is not connected or the stored grant is unusable.
   */
  static async forUser(userId: string, options: { fallbackTimeZone?: string } = {}): Promise<GoogleCalendarService> {
    const tokens = await loadTokens(userId);
    if (!tokens || (!tokens.accessToken && !tokens.refreshToken)) {
      throw new CalendarAuthError('NOT_CONNECTED', AUTH_MESSAGES.NOT_CONNECTED);
    }
    if (!tokens.refreshToken && tokens.expiryDate && tokens.expiryDate < Date.now()) {
      throw new CalendarAuthError('REAUTH_REQUIRED', AUTH_MESSAGES.REAUTH_REQUIRED);
    }

    const oauth2Client = new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET);
    oauth2Client.setCredentials({
      access_token: tokens.accessToken,
      refresh_token: tokens.refreshToken,
      expiry_date: tokens.expiryDate,
    });
    // googleapis refreshes expired access tokens automatically; keep the DB in sync.
    oauth2Client.on('tokens', (fresh) => {
      void persistRefreshedTokens(userId, fresh);
    });

    const calendar = google.calendar({ version: 'v3', auth: oauth2Client });

    let timeZone: string | undefined;
    const cached = timeZoneCache.get(userId);
    if (cached && cached.expiresAt > Date.now()) {
      timeZone = cached.timeZone;
    } else {
      try {
        const res = await callGoogle(() => calendar.calendars.get({ calendarId: CALENDAR_ID }));
        timeZone = res.data.timeZone ?? undefined;
      } catch (error) {
        if (error instanceof CalendarAuthError && error.code !== 'INSUFFICIENT_SCOPE') throw error;
        // Missing calendar.readonly scope or transient error: fall back below.
      }
      if (isValidTimeZone(timeZone)) {
        timeZoneCache.set(userId, { timeZone, expiresAt: Date.now() + 10 * 60_000 });
      }
    }

    const resolvedTimeZone = isValidTimeZone(timeZone)
      ? timeZone
      : isValidTimeZone(options.fallbackTimeZone)
        ? options.fallbackTimeZone
        : 'UTC';

    return new GoogleCalendarService(calendar, tokens.scope, resolvedTimeZone);
  }

  /** Fails fast when the stored grant is known to lack write access. */
  assertCanWrite(): void {
    if (this.grantedScope && !WRITE_SCOPES.some((scope) => this.grantedScope!.split(' ').includes(scope))) {
      throw new CalendarAuthError('INSUFFICIENT_SCOPE', AUTH_MESSAGES.INSUFFICIENT_SCOPE);
    }
  }

  toView(event: calendar_v3.Schema$Event): CalendarEventView {
    return normaliseEvent(event, this.timeZone);
  }

  async listEvents(options: ListEventsOptions): Promise<{ events: CalendarEventView[]; truncated: boolean }> {
    const endDate = options.endDate ?? options.startDate;
    const timeMin = zonedLocalToUtc(
      options.startTime ? `${options.startDate}T${options.startTime}` : options.startDate,
      this.timeZone,
    );
    const timeMax = options.endTime
      ? zonedLocalToUtc(`${endDate}T${options.endTime}`, this.timeZone)
      : zonedLocalToUtc(addDaysToDate(endDate, 1), this.timeZone);

    const limit = Math.min(Math.max(options.maxResults ?? 100, 1), 250);
    const items: calendar_v3.Schema$Event[] = [];
    let pageToken: string | undefined;
    let truncated = false;

    do {
      const res = await callGoogle(() =>
        this.calendar.events.list({
          calendarId: CALENDAR_ID,
          timeMin: timeMin.toISOString(),
          timeMax: timeMax.toISOString(),
          singleEvents: true,
          orderBy: 'startTime',
          q: options.query || undefined,
          maxResults: Math.min(250, limit - items.length),
          pageToken,
          timeZone: this.timeZone,
        }),
      );
      items.push(...(res.data.items ?? []));
      pageToken = res.data.nextPageToken ?? undefined;
      if (pageToken && items.length >= limit) {
        truncated = true;
        break;
      }
    } while (pageToken);

    const events = items.filter((e) => e.status !== 'cancelled').map((e) => this.toView(e));
    return { events, truncated };
  }

  async getEvent(eventId: string): Promise<CalendarEventView> {
    const res = await callGoogle(() => this.calendar.events.get({ calendarId: CALENDAR_ID, eventId }));
    if (res.data.status === 'cancelled') {
      throw new CalendarApiError(404, 'The calendar event was not found or was deleted.');
    }
    return this.toView(res.data);
  }

  /** Timed events that overlap [startLocal, endLocal), excluding `excludeEventId`. */
  async findConflicts(startLocal: string, endLocal: string, excludeEventId?: string): Promise<CalendarEventView[]> {
    const start = zonedLocalToUtc(startLocal, this.timeZone);
    const end = zonedLocalToUtc(endLocal, this.timeZone);
    const res = await callGoogle(() =>
      this.calendar.events.list({
        calendarId: CALENDAR_ID,
        timeMin: start.toISOString(),
        timeMax: end.toISOString(),
        singleEvents: true,
        orderBy: 'startTime',
        maxResults: 20,
      }),
    );
    return (res.data.items ?? [])
      .filter((e) => e.status !== 'cancelled' && e.id !== excludeEventId && e.start?.dateTime && e.transparency !== 'transparent')
      .map((e) => this.toView(e));
  }

  async createEvent(input: NewEventInput): Promise<CalendarEventView> {
    this.assertCanWrite();
    const requestBody: calendar_v3.Schema$Event = {
      summary: input.title,
      description: input.description,
      location: input.location,
      ...this.timeFields(input.allDay, input.startLocal, input.endLocal),
    };
    const res = await callGoogle(() =>
      this.calendar.events.insert({ calendarId: CALENDAR_ID, requestBody, sendUpdates: 'none' }),
    );
    return this.toView(res.data);
  }

  /** Partial update: only fields present in `changes` are sent to Google. */
  async patchEvent(eventId: string, changes: EventChanges, allDay: boolean): Promise<CalendarEventView> {
    this.assertCanWrite();
    const requestBody: calendar_v3.Schema$Event = {};
    if (changes.title !== undefined) requestBody.summary = changes.title;
    if (changes.description !== undefined) requestBody.description = changes.description;
    if (changes.location !== undefined) requestBody.location = changes.location;
    if (changes.startLocal && changes.endLocal) {
      Object.assign(requestBody, this.timeFields(allDay, changes.startLocal, changes.endLocal));
    }
    const res = await callGoogle(() =>
      this.calendar.events.patch({ calendarId: CALENDAR_ID, eventId, requestBody, sendUpdates: 'none' }),
    );
    return this.toView(res.data);
  }

  async deleteEvent(eventId: string): Promise<void> {
    this.assertCanWrite();
    await callGoogle(() => this.calendar.events.delete({ calendarId: CALENDAR_ID, eventId, sendUpdates: 'none' }));
  }

  private timeFields(allDay: boolean, startLocal: string, endLocal: string) {
    if (allDay) {
      // Google's all-day end date is exclusive; our endLocal is the inclusive last day.
      return { start: { date: startLocal.slice(0, 10) }, end: { date: addDaysToDate(endLocal.slice(0, 10), 1) } };
    }
    return {
      start: { dateTime: `${startLocal}:00`, timeZone: this.timeZone },
      end: { dateTime: `${endLocal}:00`, timeZone: this.timeZone },
    };
  }
}

export function normaliseEvent(event: calendar_v3.Schema$Event, timeZone: string): CalendarEventView {
  const allDay = Boolean(event.start?.date && !event.start?.dateTime);
  let startISO: string;
  let endISO: string;
  let startLocal: string;
  let endLocal: string;

  if (allDay) {
    const startDate = event.start!.date!;
    const endExclusive = event.end?.date ?? addDaysToDate(startDate, 1);
    startISO = zonedLocalToUtc(startDate, timeZone).toISOString();
    endISO = zonedLocalToUtc(endExclusive, timeZone).toISOString();
    startLocal = startDate;
    endLocal = addDaysToDate(endExclusive, -1);
  } else {
    const start = new Date(event.start?.dateTime ?? 0);
    const end = new Date(event.end?.dateTime ?? event.start?.dateTime ?? 0);
    startISO = start.toISOString();
    endISO = end.toISOString();
    startLocal = toLocalDateTime(start, timeZone);
    endLocal = toLocalDateTime(end, timeZone);
  }

  const self = event.attendees?.find((a) => a.self);
  return {
    id: event.id ?? '',
    title: event.summary?.trim() || 'Untitled Event',
    description: htmlToPlainText(event.description ?? ''),
    allDay,
    startISO,
    endISO,
    startLocal,
    endLocal,
    timeZone,
    location: event.location ?? undefined,
    attendeesCount: event.attendees?.length ?? 0,
    selfResponseStatus: self?.responseStatus ?? undefined,
    isRecurringInstance: Boolean(event.recurringEventId),
    status: event.status ?? undefined,
    updated: event.updated ?? undefined,
    htmlLink: event.htmlLink ?? undefined,
  };
}

/** Local calendar date ('YYYY-MM-DD') an event view starts on. */
export function eventLocalDate(event: CalendarEventView): string {
  return event.allDay ? event.startLocal : toLocalDate(new Date(event.startISO), event.timeZone);
}
