/**
 * Gemini function-calling tools for the AI Timesheet Assistant.
 *
 * Every argument the model produces is validated with Zod before use.
 * Read tools run immediately against the authenticated user's primary calendar.
 * Write tools (create/update/delete) never write: they queue operations that
 * become a single pending proposal the user must confirm in the UI.
 */
import type { FunctionCall, FunctionDeclaration } from '@google/genai';
import { z, ZodError } from 'zod';
import {
  CalendarApiError,
  CalendarAuthError,
  type GoogleCalendarService,
} from '@/lib/calendar/google-calendar';
import {
  daysInclusive,
  isValidDateStr,
  isValidLocalDateTime,
  TIME_RE,
  toLocalDateTime,
  zonedLocalToUtc,
} from '@/lib/calendar/timezone';
import { sanitiseText, truncate } from '@/lib/text';
import { aiConfig } from './config';
import { AiServiceError } from './gemini';
import { improveEventDescription, MAX_DESCRIPTION_LENGTH, DEFAULT_IMPROVE_INSTRUCTIONS } from './description';
import { buildTimesheet, summariseTimesheetForModel } from './timesheet';
import { AiInputError } from './errors';
import { createPendingAction, supersedeDescriptionProposals } from './actions';
import type { CalendarEventView, CalendarOperation, ChatAttachment, EventChanges } from '@/types/ai';

export interface ToolContext {
  userId: string;
  conversationId: string;
  calendar: GoogleCalendarService | null;
  calendarUnavailableReason?: string;
  timeZone: string;
  attachments: ChatAttachment[];
  /** Write operations queued this turn; persisted as one proposal under batchActionId. */
  pendingOperations: CalendarOperation[];
  batchActionId: string;
  descriptionImprovements: number;
  timesheets: number;
  /** Epoch ms by which all AI calls in this turn must finish. */
  deadline: number;
  /** Set when a Google auth problem occurs so the UI can offer to reconnect. */
  authError?: { code: string; message: string };
}

type ToolResult = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Validation schemas
// ---------------------------------------------------------------------------

const dateStr = z.string().refine(isValidDateStr, 'must be a valid date in YYYY-MM-DD format');
const localDateTime = z.string().refine(isValidLocalDateTime, 'must be a local date-time in YYYY-MM-DDTHH:mm format');
const timeStr = z.string().regex(TIME_RE, 'must be HH:mm (24-hour)');
const eventIdSchema = z.string().min(1).max(1024).regex(/^[^\s/?#]+$/, 'is not a valid event ID');
const optionalText = (max: number) => z.string().max(max * 2).transform((s) => sanitiseText(s, max)).optional();

const schemas = {
  get_calendar_events: z
    .object({
      startDate: dateStr,
      endDate: dateStr.optional(),
      startTime: timeStr.optional(),
      endTime: timeStr.optional(),
      query: optionalText(200),
      maxResults: z.number().int().min(1).max(100).optional(),
      showToUser: z.boolean().optional(),
    })
    .refine((a) => !a.endDate || a.endDate >= a.startDate, 'endDate must not be before startDate')
    .refine((a) => daysInclusive(a.startDate, a.endDate ?? a.startDate) <= 62, 'date range must be 62 days or less'),
  get_calendar_event_by_id: z.object({ eventId: eventIdSchema }),
  create_calendar_event: z.object({
    title: z.string().trim().min(1).max(300),
    startDateTime: localDateTime.optional(),
    endDateTime: localDateTime.optional(),
    allDayDate: dateStr.optional(),
    allDayEndDate: dateStr.optional(),
    description: optionalText(MAX_DESCRIPTION_LENGTH),
    location: optionalText(500),
  }),
  update_calendar_event: z.object({
    eventId: eventIdSchema,
    title: z.string().trim().min(1).max(300).optional(),
    description: z.string().max(MAX_DESCRIPTION_LENGTH * 2).optional(),
    location: optionalText(500),
    startDateTime: localDateTime.optional(),
    endDateTime: localDateTime.optional(),
    moveToDate: dateStr.optional(),
    moveByMinutes: z.number().int().min(-10080).max(10080).optional(),
    extendByMinutes: z.number().int().min(-1440).max(1440).optional(),
  }),
  delete_calendar_event: z.object({ eventId: eventIdSchema }),
  improve_event_description: z.object({
    eventId: eventIdSchema,
    instructions: optionalText(2000),
    additionalContext: optionalText(3000),
    currentDraft: optionalText(MAX_DESCRIPTION_LENGTH),
  }),
  generate_timesheet_summary: z.object({
    startDate: dateStr,
    endDate: dateStr,
    groupBy: z.enum(['date', 'project']).optional(),
    excludeEventIds: z.array(eventIdSchema).max(200).optional(),
    excludeKeywords: z.array(z.string().max(100)).max(20).optional(),
  }),
};

type ToolName = keyof typeof schemas;

// ---------------------------------------------------------------------------
// Declarations sent to Gemini (JSON Schema)
// ---------------------------------------------------------------------------

const DATE = { type: 'string', description: 'Date in YYYY-MM-DD format.' };
const LOCAL_DT = { type: 'string', description: "Local wall-clock date-time in the user's time zone, YYYY-MM-DDTHH:mm (24h)." };
const EVENT_ID = { type: 'string', description: 'Google Calendar event ID exactly as returned by a previous tool call.' };

export const toolDeclarations: FunctionDeclaration[] = [
  {
    name: 'get_calendar_events',
    description:
      "List events from the user's primary Google Calendar for a date range (inclusive), optionally limited to a time window or a text search.",
    parametersJsonSchema: {
      type: 'object',
      properties: {
        startDate: DATE,
        endDate: { ...DATE, description: 'Last date (inclusive). Defaults to startDate.' },
        startTime: { type: 'string', description: 'Optional HH:mm lower bound applied to startDate.' },
        endTime: { type: 'string', description: 'Optional HH:mm upper bound applied to endDate.' },
        query: { type: 'string', description: 'Optional free-text search (title, description, attendees).' },
        maxResults: { type: 'integer', description: 'Max events to return (1-100). Default 100.' },
        showToUser: {
          type: 'boolean',
          description: 'Show the events as cards in the chat. Default true. Use false for internal lookups.',
        },
      },
      required: ['startDate'],
    },
  },
  {
    name: 'get_calendar_event_by_id',
    description: 'Get full details of one calendar event by its ID.',
    parametersJsonSchema: { type: 'object', properties: { eventId: EVENT_ID }, required: ['eventId'] },
  },
  {
    name: 'create_calendar_event',
    description:
      'Propose a new calendar event (requires user confirmation). For timed events provide startDateTime and endDateTime; for all-day events provide allDayDate (and optionally allDayEndDate). Never guess missing times or durations: ask first.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        startDateTime: LOCAL_DT,
        endDateTime: LOCAL_DT,
        allDayDate: DATE,
        allDayEndDate: { ...DATE, description: 'Inclusive last day of a multi-day all-day event.' },
        description: { type: 'string' },
        location: { type: 'string' },
      },
      required: ['title'],
    },
  },
  {
    name: 'update_calendar_event',
    description:
      'Propose changes to an existing event (requires user confirmation). Only provided fields change; attendees, recurrence and other fields are preserved. For time changes use ONE of: startDateTime/endDateTime (if only start is given the duration is kept), moveToDate (same time on another date), moveByMinutes (shift start and end), extendByMinutes (change end only).',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        eventId: EVENT_ID,
        title: { type: 'string' },
        description: { type: 'string', description: 'Full replacement description text.' },
        location: { type: 'string' },
        startDateTime: LOCAL_DT,
        endDateTime: LOCAL_DT,
        moveToDate: DATE,
        moveByMinutes: { type: 'integer', description: 'Positive = later, negative = earlier.' },
        extendByMinutes: { type: 'integer', description: 'Positive = longer, negative = shorter.' },
      },
      required: ['eventId'],
    },
  },
  {
    name: 'delete_calendar_event',
    description: 'Propose deleting an event (requires user confirmation).',
    parametersJsonSchema: { type: 'object', properties: { eventId: EVENT_ID }, required: ['eventId'] },
  },
  {
    name: 'improve_event_description',
    description:
      "Generate an improved, professional description for an existing event using only facts from the event and the user's input. Shows the original and the draft side by side for the user to edit and apply. Does not modify the calendar.",
    parametersJsonSchema: {
      type: 'object',
      properties: {
        eventId: EVENT_ID,
        instructions: { type: 'string', description: "The user's style/content instructions, e.g. 'more concise'." },
        additionalContext: {
          type: 'string',
          description: 'Facts about the work supplied by the user in chat (features, bugs, outcomes...).',
        },
        currentDraft: { type: 'string', description: 'The latest draft when the user asks to refine it.' },
      },
      required: ['eventId'],
    },
  },
  {
    name: 'generate_timesheet_summary',
    description:
      'Build a timesheet from calendar events for a date range (max 31 days). The app computes durations and overlap-aware totals and shows an editable table. All-day and declined events are excluded automatically.',
    parametersJsonSchema: {
      type: 'object',
      properties: {
        startDate: DATE,
        endDate: DATE,
        groupBy: { type: 'string', enum: ['date', 'project'] },
        excludeEventIds: { type: 'array', items: { type: 'string' } },
        excludeKeywords: {
          type: 'array',
          items: { type: 'string' },
          description: 'Exclude events whose title contains any of these words (e.g. "lunch").',
        },
      },
      required: ['startDate', 'endDate'],
    },
  },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function eventForModel(event: CalendarEventView, descriptionLimit: number) {
  return {
    id: event.id,
    title: event.title,
    start: event.startLocal,
    end: event.endLocal,
    allDay: event.allDay,
    description: truncate(event.description, descriptionLimit),
    location: event.location,
    attendees: event.attendeesCount || undefined,
    myResponse: event.selfResponseStatus,
    recurring: event.isRecurringInstance || undefined,
  };
}

function requireCalendar(ctx: ToolContext): GoogleCalendarService {
  if (!ctx.calendar) {
    throw new CalendarAuthError('NOT_CONNECTED', ctx.calendarUnavailableReason ?? 'Google Calendar is not connected.');
  }
  return ctx.calendar;
}

function assertNotQueued(ctx: ToolContext, eventId: string) {
  if (ctx.pendingOperations.some((op) => op.kind !== 'create' && op.eventId === eventId)) {
    throw new AiInputError(
      'This event already has a proposed change in this turn. Combine all changes for one event into a single update call.'
    );
  }
}

const proposalResponse = (ctx: ToolContext, summary: string, extra: ToolResult = {}): ToolResult => ({
  status: 'proposed',
  proposalId: ctx.batchActionId,
  summary,
  ...extra,
  important: 'NOT applied yet. The user must review and confirm this proposal in the app.',
});

function conflictsForModel(conflicts: CalendarEventView[]) {
  return conflicts.map((c) => ({ id: c.id, title: c.title, start: c.startLocal, end: c.endLocal }));
}

// ---------------------------------------------------------------------------
// Executors
// ---------------------------------------------------------------------------

const executors: { [K in ToolName]: (args: z.infer<(typeof schemas)[K]>, ctx: ToolContext) => Promise<ToolResult> } = {
  async get_calendar_events(args, ctx) {
    const calendar = requireCalendar(ctx);
    const { events, truncated } = await calendar.listEvents({
      startDate: args.startDate,
      endDate: args.endDate,
      startTime: args.startTime,
      endTime: args.endTime,
      query: args.query,
      maxResults: args.maxResults ?? 100,
    });
    if (args.showToUser !== false && events.length > 0) {
      const range = args.endDate && args.endDate !== args.startDate ? `${args.startDate} → ${args.endDate}` : args.startDate;
      ctx.attachments.push({ type: 'events', heading: `Calendar events · ${range}`, events });
    }
    return {
      timeZone: calendar.timeZone,
      count: events.length,
      truncated,
      events: events.map((e) => eventForModel(e, events.length > 30 ? 150 : 400)),
    };
  },

  async get_calendar_event_by_id(args, ctx) {
    const event = await requireCalendar(ctx).getEvent(args.eventId);
    return { event: eventForModel(event, 4000) };
  },

  async create_calendar_event(args, ctx) {
    const calendar = requireCalendar(ctx);
    calendar.assertCanWrite();

    let op: Extract<CalendarOperation, { kind: 'create' }>;
    if (args.allDayDate) {
      const end = args.allDayEndDate ?? args.allDayDate;
      if (end < args.allDayDate) throw new AiInputError('allDayEndDate must not be before allDayDate.');
      op = {
        kind: 'create',
        create: { title: args.title, description: args.description, location: args.location, allDay: true, startLocal: args.allDayDate, endLocal: end },
      };
    } else {
      if (!args.startDateTime || !args.endDateTime) {
        throw new AiInputError(
          'Both startDateTime and endDateTime are required for a timed event. Ask the user for the missing start time or duration instead of guessing.'
        );
      }
      const start = zonedLocalToUtc(args.startDateTime, calendar.timeZone).getTime();
      const end = zonedLocalToUtc(args.endDateTime, calendar.timeZone).getTime();
      if (end <= start) throw new AiInputError('endDateTime must be after startDateTime.');
      if (end - start > 7 * 86_400_000) throw new AiInputError('Events longer than 7 days are not supported.');
      const conflicts = await calendar.findConflicts(args.startDateTime, args.endDateTime);
      op = {
        kind: 'create',
        create: { title: args.title, description: args.description, location: args.location, allDay: false, startLocal: args.startDateTime, endLocal: args.endDateTime },
        conflicts,
      };
    }
    ctx.pendingOperations.push(op);
    return proposalResponse(ctx, `Create "${args.title}" ${op.create.startLocal} → ${op.create.endLocal}`, {
      conflicts: conflictsForModel(op.conflicts ?? []),
    });
  },

  async update_calendar_event(args, ctx) {
    const calendar = requireCalendar(ctx);
    calendar.assertCanWrite();
    assertNotQueued(ctx, args.eventId);
    const before = await calendar.getEvent(args.eventId);

    const timeModes = [
      args.startDateTime || args.endDateTime ? 'explicit' : null,
      args.moveToDate ? 'moveToDate' : null,
      args.moveByMinutes !== undefined ? 'moveBy' : null,
      args.extendByMinutes !== undefined ? 'extendBy' : null,
    ].filter(Boolean);
    if (timeModes.length > 1) {
      throw new AiInputError('Use only one way of changing the time (explicit times, moveToDate, moveByMinutes or extendByMinutes).');
    }

    const changes: EventChanges = {};
    if (args.title !== undefined && args.title !== before.title) changes.title = args.title;
    if (args.description !== undefined) {
      const description = sanitiseText(args.description, MAX_DESCRIPTION_LENGTH);
      if (description !== before.description) changes.description = description;
    }
    if (args.location !== undefined && args.location !== (before.location ?? '')) changes.location = args.location;

    if (timeModes.length === 1) {
      if (before.allDay) {
        throw new AiInputError('Changing the time of all-day events is not supported. Ask the user to do it in Google Calendar.');
      }
      const tz = calendar.timeZone;
      const oldStart = Date.parse(before.startISO);
      const oldEnd = Date.parse(before.endISO);
      const duration = oldEnd - oldStart;
      let newStart = oldStart;
      let newEnd = oldEnd;

      if (args.startDateTime) {
        newStart = zonedLocalToUtc(args.startDateTime, tz).getTime();
        newEnd = args.endDateTime ? zonedLocalToUtc(args.endDateTime, tz).getTime() : newStart + duration;
      } else if (args.endDateTime) {
        newEnd = zonedLocalToUtc(args.endDateTime, tz).getTime();
      } else if (args.moveToDate) {
        newStart = zonedLocalToUtc(`${args.moveToDate}T${before.startLocal.slice(11)}`, tz).getTime();
        newEnd = newStart + duration;
      } else if (args.moveByMinutes !== undefined) {
        newStart = oldStart + args.moveByMinutes * 60_000;
        newEnd = oldEnd + args.moveByMinutes * 60_000;
      } else if (args.extendByMinutes !== undefined) {
        newEnd = oldEnd + args.extendByMinutes * 60_000;
      }

      if (newEnd <= newStart) throw new AiInputError('The resulting end time must be after the start time.');
      if (newStart !== oldStart || newEnd !== oldEnd) {
        changes.startLocal = toLocalDateTime(new Date(newStart), tz);
        changes.endLocal = toLocalDateTime(new Date(newEnd), tz);
      }
    }

    if (Object.keys(changes).length === 0) {
      return { status: 'no_change', message: 'The requested values are identical to the current event. Nothing to change.' };
    }

    const conflicts =
      changes.startLocal && changes.endLocal ? await calendar.findConflicts(changes.startLocal, changes.endLocal, before.id) : [];
    ctx.pendingOperations.push({ kind: 'update', eventId: before.id, before, changes, conflicts });
    return proposalResponse(ctx, `Update "${before.title}": ${Object.keys(changes).join(', ')}`, {
      newStart: changes.startLocal,
      newEnd: changes.endLocal,
      conflicts: conflictsForModel(conflicts),
      preserved: 'Attendees, recurrence, reminders and other fields are unchanged.',
    });
  },

  async delete_calendar_event(args, ctx) {
    const calendar = requireCalendar(ctx);
    calendar.assertCanWrite();
    assertNotQueued(ctx, args.eventId);
    const before = await calendar.getEvent(args.eventId);
    ctx.pendingOperations.push({ kind: 'delete', eventId: before.id, before });
    return proposalResponse(ctx, `Delete "${before.title}" (${before.startLocal})`, {
      note: before.isRecurringInstance ? 'Only this occurrence of the recurring event would be deleted.' : undefined,
      attendeesNotified: false,
    });
  },

  async improve_event_description(args, ctx) {
    const calendar = requireCalendar(ctx);
    if (ctx.descriptionImprovements >= aiConfig.maxDescriptionImprovementsPerTurn) {
      throw new AiInputError(
        `At most ${aiConfig.maxDescriptionImprovementsPerTurn} descriptions can be improved per message. Ask the user to continue with the rest in a follow-up message.`
      );
    }
    ctx.descriptionImprovements++;
    const event = await calendar.getEvent(args.eventId);
    const result = await improveEventDescription({
      event,
      instructions: args.instructions,
      additionalContext: args.additionalContext,
      currentDraft: args.currentDraft,
      deadline: ctx.deadline,
    });

    const actionId = await createPendingAction({
      userId: ctx.userId,
      conversationId: ctx.conversationId,
      kind: 'description_update',
      operations: [{ kind: 'update', eventId: event.id, before: event, changes: { description: result.improvedDescription } }],
    });
    await supersedeDescriptionProposals({ userId: ctx.userId, conversationId: ctx.conversationId, eventId: event.id, exceptActionId: actionId });

    ctx.attachments.push({
      type: 'description_proposal',
      actionId,
      event,
      original: event.description,
      improved: result.improvedDescription,
      status: result.status,
      questions: result.questions,
      instructions: args.instructions ?? DEFAULT_IMPROVE_INSTRUCTIONS,
      additionalContext: args.additionalContext,
      state: 'pending',
    });

    return {
      status: result.status,
      eventId: event.id,
      eventTitle: event.title,
      improvedDescription: result.improvedDescription,
      questions: result.questions,
      draftId: actionId,
      important: 'Shown to the user side by side with Edit / Apply buttons. NOT applied to the calendar yet.',
    };
  },

  async generate_timesheet_summary(args, ctx) {
    const calendar = requireCalendar(ctx);
    if (ctx.timesheets >= 2) throw new AiInputError('Only two timesheets can be generated per message.');
    ctx.timesheets++;
    const timesheet = await buildTimesheet(calendar, { ...args, deadline: ctx.deadline });
    ctx.attachments.push({ type: 'timesheet', timesheet });
    return summariseTimesheetForModel(timesheet);
  },
};

/** Validates and executes one model function call. Never throws: errors are returned to the model. */
export async function executeToolCall(call: FunctionCall, ctx: ToolContext): Promise<ToolResult> {
  const name = call.name as ToolName;
  if (!name || !(name in schemas)) {
    return { error: 'UNKNOWN_TOOL', message: `Tool "${call.name}" does not exist.` };
  }
  try {
    const args = schemas[name].parse(call.args ?? {});
    return await (executors[name] as (a: any, c: ToolContext) => Promise<ToolResult>)(args, ctx);
  } catch (error) {
    if (error instanceof ZodError) {
      return {
        error: 'INVALID_ARGUMENTS',
        details: error.issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`),
        hint: 'Correct the arguments, or ask the user for the missing or ambiguous information.',
      };
    }
    if (error instanceof AiInputError) return { error: 'INVALID_REQUEST', message: error.message };
    if (error instanceof CalendarAuthError) {
      ctx.authError = { code: error.code, message: error.message };
      return { error: 'GOOGLE_AUTH', message: error.message };
    }
    if (error instanceof CalendarApiError) return { error: 'CALENDAR_ERROR', status: error.status, message: error.message };
    if (error instanceof AiServiceError) return { error: 'AI_ERROR', message: error.message };
    console.error(`[ai-tools] ${name} failed`, error);
    return { error: 'INTERNAL_ERROR', message: 'The operation failed unexpectedly.' };
  }
}
