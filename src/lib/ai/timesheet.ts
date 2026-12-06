import { z } from 'zod';
import { generateStructured } from './gemini';
import { aiConfig } from './config';
import { TIMESHEET_RESPONSE_SCHEMA, TIMESHEET_SYSTEM_PROMPT, wrapUntrusted } from './prompts';
import { eventLocalDate, type GoogleCalendarService } from '@/lib/calendar/google-calendar';
import { daysInclusive, isValidDateStr, toLocalTime } from '@/lib/calendar/timezone';
import { findOverlaps } from '@/lib/timesheet/compute';
import { sanitiseText, truncate } from '@/lib/text';
import type { TimesheetData, TimesheetEntry } from '@/types/ai';

import { AiInputError } from './errors';

export interface BuildTimesheetOptions {
  startDate: string;
  endDate: string;
  groupBy?: 'date' | 'project';
  excludeEventIds?: string[];
  excludeKeywords?: string[];
  /** Epoch ms by which the AI call must finish. */
  deadline?: number;
}

const aiResultSchema = z.object({
  entries: z.array(
    z.object({
      eventId: z.string(),
      activity: z.string(),
      description: z.string(),
      project: z.string(),
      needsClarification: z.boolean(),
      clarificationNote: z.string(),
      likelyPersonal: z.boolean(),
    })
  ),
  summary: z.string(),
});

/**
 * Builds a timesheet from real calendar events. Times, durations and overlaps
 * come from the calendar; Gemini only writes professional wording and flags.
 */
export async function buildTimesheet(calendar: GoogleCalendarService, options: BuildTimesheetOptions): Promise<TimesheetData> {
  const { startDate, endDate } = options;
  if (!isValidDateStr(startDate) || !isValidDateStr(endDate)) throw new AiInputError('Dates must be YYYY-MM-DD.');
  if (endDate < startDate) throw new AiInputError('endDate must not be before startDate.');
  if (daysInclusive(startDate, endDate) > aiConfig.maxTimesheetDays) {
    throw new AiInputError(`Timesheets are limited to ${aiConfig.maxTimesheetDays} days per request.`);
  }

  const { events, truncated } = await calendar.listEvents({ startDate, endDate, maxResults: aiConfig.maxTimesheetEvents });
  const excludeIds = new Set(options.excludeEventIds ?? []);
  const keywords = (options.excludeKeywords ?? []).map((k) => k.toLowerCase().trim()).filter(Boolean);

  const excluded: TimesheetData['excluded'] = [];
  const candidates = events.filter((event) => {
    const reason = event.allDay
      ? 'All-day event'
      : event.selfResponseStatus === 'declined'
        ? 'Declined'
        : excludeIds.has(event.id)
          ? 'Excluded by request'
          : keywords.find((k) => event.title.toLowerCase().includes(k))
            ? 'Matched excluded keyword'
            : Date.parse(event.endISO) <= Date.parse(event.startISO)
              ? 'Zero duration'
              : null;
    if (reason) excluded.push({ eventId: event.id, title: event.title, reason });
    return !reason;
  });

  const base: TimesheetData = {
    startDate,
    endDate,
    timeZone: calendar.timeZone,
    groupBy: options.groupBy ?? 'date',
    entries: [],
    excluded,
    summary: '',
    generatedAt: new Date().toISOString(),
    truncated,
  };
  // No events → no AI call.
  if (candidates.length === 0) {
    return { ...base, summary: 'No timed calendar events were found for this period.' };
  }

  const aiResult = await generateStructured({
    systemInstruction: TIMESHEET_SYSTEM_PROMPT,
    prompt: `Prepare timesheet entries for these ${candidates.length} calendar events (${startDate} to ${endDate}).\n\n${wrapUntrusted(
      'events',
      candidates.map((e) => ({
        eventId: e.id,
        title: e.title,
        description: truncate(e.description, 1000),
        date: eventLocalDate(e),
      }))
    )}`,
    jsonSchema: TIMESHEET_RESPONSE_SCHEMA,
    validator: aiResultSchema,
    deadline: options.deadline,
  });

  const byId = new Map(aiResult.entries.map((entry) => [entry.eventId, entry]));
  const overlaps = findOverlaps(candidates.map((e) => ({ eventId: e.id, startISO: e.startISO, endISO: e.endISO })));

  const entries: TimesheetEntry[] = candidates.map((event) => {
    const ai = byId.get(event.id);
    const start = new Date(event.startISO);
    const end = new Date(event.endISO);
    const likelyPersonal = ai?.likelyPersonal ?? false;
    return {
      eventId: event.id,
      date: eventLocalDate(event),
      startISO: event.startISO,
      endISO: event.endISO,
      startTime: toLocalTime(start, calendar.timeZone),
      endTime: toLocalTime(end, calendar.timeZone),
      durationMinutes: Math.round((end.getTime() - start.getTime()) / 60_000),
      originalTitle: event.title,
      originalDescription: event.description,
      activity: sanitiseText(ai?.activity || event.title, 120),
      description: sanitiseText(ai?.description || event.description || event.title, 1000),
      project: sanitiseText(ai?.project || 'General', 80),
      needsClarification: ai ? ai.needsClarification : true,
      clarificationNote: ai ? sanitiseText(ai.clarificationNote, 300) || undefined : 'Not processed by the AI; please review.',
      likelyPersonal,
      // Suggested personal events start excluded; the user can include them.
      included: !likelyPersonal,
      overlapsWith: overlaps.get(event.id) ?? [],
    };
  });

  return { ...base, entries, summary: sanitiseText(aiResult.summary, 2000) };
}

/** Compact version of a timesheet for the chat model (keeps token usage low). */
export function summariseTimesheetForModel(data: TimesheetData) {
  const included = data.entries.filter((e) => e.included);
  return {
    period: { startDate: data.startDate, endDate: data.endDate },
    entryCount: data.entries.length,
    excludedCount: data.excluded.length,
    suggestedPersonal: data.entries.filter((e) => e.likelyPersonal).map((e) => e.originalTitle),
    needsClarification: data.entries
      .filter((e) => e.needsClarification)
      .map((e) => ({ eventId: e.eventId, title: e.originalTitle, question: e.clarificationNote })),
    overlappingEntries: data.entries.filter((e) => e.overlapsWith.length > 0).length,
    entries: included.slice(0, 60).map((e) => ({
      date: e.date,
      time: `${e.startTime}-${e.endTime}`,
      activity: e.activity,
      project: e.project,
    })),
    summary: data.summary,
    truncated: data.truncated,
    note: 'The full editable timesheet with computed totals is displayed to the user in the app.',
  };
}
