import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import connectDB from '@/lib/mongodb';
import Log from '@/lib/models/Log';
import { CalendarApiError, CalendarAuthError, GoogleCalendarService } from '@/lib/calendar/google-calendar';
import { isValidDateStr } from '@/lib/calendar/timezone';

export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { date, timeZone } = await request.json();

    if (!date || typeof date !== 'string' || !isValidDateStr(date)) {
      return NextResponse.json({ error: 'A valid date (YYYY-MM-DD) is required' }, { status: 400 });
    }

    await connectDB();

    // Tokens are loaded (and refreshed) server-side from the database.
    const calendar = await GoogleCalendarService.forUser(session.user.id, { fallbackTimeZone: timeZone });
    const { events } = await calendar.listEvents({ startDate: date, maxResults: 250 });

    // Convert Google Calendar events to log entries
    const calendarEntries = events.map((event) => ({
      type: 'calendar' as const,
      startTime: event.allDay ? event.startLocal : event.startISO,
      endTime: event.allDay ? event.endLocal : event.endISO,
      title: event.title,
      description: event.description,
      sourceId: event.id,
    }));

    // Get existing log for the date
    let log = await Log.findOne({ userId: session.user.id, date });

    if (!log) {
      log = new Log({
        userId: session.user.id,
        date,
        entries: [],
      });
    }

    // Remove existing calendar entries and add new ones (prevents duplicates)
    log.entries = log.entries.filter((entry: any) => entry.type !== 'calendar');
    log.entries.push(...calendarEntries);

    // Sort all entries by start time to maintain chronological order
    log.entries.sort((a: any, b: any) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());

    await log.save();

    return NextResponse.json({
      message: 'Calendar synced successfully',
      entriesAdded: calendarEntries.length,
      log,
    });
  } catch (error) {
    if (error instanceof CalendarAuthError) {
      return NextResponse.json(
        { error: error.message, code: error.code, needsReauth: error.code !== 'NOT_CONNECTED' },
        { status: error.code === 'NOT_CONNECTED' ? 400 : 401 }
      );
    }
    if (error instanceof CalendarApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Error syncing calendar:', error);
    return NextResponse.json(
      { error: 'Failed to sync calendar' },
      { status: 500 }
    );
  }
}
