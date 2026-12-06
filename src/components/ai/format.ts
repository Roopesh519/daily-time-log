import { formatDateLabel, formatMinutes } from '@/lib/calendar/timezone';
import type { CalendarEventView } from '@/types/ai';

/** "Sun, Dec 6, 2026 · 09:00–10:30" in the event's calendar time zone. */
export function formatEventWhen(event: Pick<CalendarEventView, 'allDay' | 'startLocal' | 'endLocal'>): string {
  const startDate = event.startLocal.slice(0, 10);
  const endDate = event.endLocal.slice(0, 10);
  if (event.allDay) {
    return startDate === endDate
      ? `${formatDateLabel(startDate)} · All day`
      : `${formatDateLabel(startDate)} – ${formatDateLabel(endDate)} · All day`;
  }
  const startTime = event.startLocal.slice(11, 16);
  const endTime = event.endLocal.slice(11, 16);
  return startDate === endDate
    ? `${formatDateLabel(startDate)} · ${startTime}–${endTime}`
    : `${formatDateLabel(startDate)} ${startTime} – ${formatDateLabel(endDate)} ${endTime}`;
}

export function formatLocalRange(startLocal: string, endLocal: string): string {
  return formatEventWhen({ allDay: false, startLocal, endLocal });
}

export function eventDurationLabel(event: Pick<CalendarEventView, 'allDay' | 'startISO' | 'endISO'>): string {
  if (event.allDay) return 'All day';
  return formatMinutes((Date.parse(event.endISO) - Date.parse(event.startISO)) / 60_000);
}
