import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import connectDB from '@/lib/mongodb';
import { GoogleCalendarService } from '@/lib/calendar/google-calendar';
import { isValidDateStr } from '@/lib/calendar/timezone';
import { buildTimesheet } from '@/lib/ai/timesheet';
import { enforceAiRateLimit, errorResponse, parseBody, requireUser } from '@/lib/ai/http';

export const runtime = 'nodejs';
export const maxDuration = 60;

const dateStr = z.string().refine(isValidDateStr, 'must be YYYY-MM-DD');

const bodySchema = z.object({
  startDate: dateStr,
  endDate: dateStr,
  groupBy: z.enum(['date', 'project']).optional(),
  excludeEventIds: z.array(z.string().min(1).max(1024)).max(200).optional(),
  excludeKeywords: z.array(z.string().max(100)).max(20).optional(),
  timeZone: z.string().max(64).optional(),
});

/** Generate a timesheet directly (without the chat) for a date range. */
export async function POST(request: NextRequest) {
  try {
    const user = await requireUser();
    const body = await parseBody(request, bodySchema);
    await connectDB();
    await enforceAiRateLimit(user.id);

    const calendar = await GoogleCalendarService.forUser(user.id, { fallbackTimeZone: body.timeZone });
    const timesheet = await buildTimesheet(calendar, body);
    return NextResponse.json({ timesheet });
  } catch (error) {
    return errorResponse(error);
  }
}
