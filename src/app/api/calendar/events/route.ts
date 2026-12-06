import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { GoogleCalendarService } from '@/lib/calendar/google-calendar';
import { daysInclusive, isValidDateStr } from '@/lib/calendar/timezone';
import { errorResponse, requireUser } from '@/lib/ai/http';

export const runtime = 'nodejs';

const querySchema = z
  .object({
    startDate: z.string().refine(isValidDateStr, 'startDate must be YYYY-MM-DD'),
    endDate: z.string().refine(isValidDateStr, 'endDate must be YYYY-MM-DD').optional(),
    q: z.string().max(200).optional(),
    timeZone: z.string().max(64).optional(),
  })
  .refine((v) => !v.endDate || (v.endDate >= v.startDate && daysInclusive(v.startDate, v.endDate) <= 62), 'invalid date range');

/** Read-only list of the user's primary-calendar events (used by the assistant's event picker). */
export async function GET(request: NextRequest) {
  try {
    const user = await requireUser();
    const params = Object.fromEntries(request.nextUrl.searchParams.entries());
    const query = querySchema.parse(params);
    const calendar = await GoogleCalendarService.forUser(user.id, { fallbackTimeZone: query.timeZone });
    const { events, truncated } = await calendar.listEvents({
      startDate: query.startDate,
      endDate: query.endDate,
      query: query.q,
      maxResults: 100,
    });
    return NextResponse.json({ timeZone: calendar.timeZone, events, truncated });
  } catch (error) {
    return errorResponse(error);
  }
}
