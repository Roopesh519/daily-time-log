import { NextRequest, NextResponse } from 'next/server';
import { GoogleCalendarService } from '@/lib/calendar/google-calendar';
import { errorResponse, HttpError, requireUser } from '@/lib/ai/http';

export const runtime = 'nodejs';

/** Read-only details of one event in the user's primary calendar. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  try {
    const user = await requireUser();
    const { eventId } = await params;
    if (!eventId || eventId.length > 1024 || /[\s/?#]/.test(eventId)) throw new HttpError(400, 'Invalid event id.');
    const calendar = await GoogleCalendarService.forUser(user.id, {
      fallbackTimeZone: request.nextUrl.searchParams.get('timeZone') ?? undefined,
    });
    const event = await calendar.getEvent(eventId);
    return NextResponse.json({ event });
  } catch (error) {
    return errorResponse(error);
  }
}
