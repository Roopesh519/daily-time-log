/**
 * Types shared by the AI Timesheet Assistant API routes and UI components.
 */

/** A Google Calendar event normalised for display and for the AI tools. */
export interface CalendarEventView {
  id: string;
  title: string;
  /** Plain-text description (HTML from Google Calendar is converted). */
  description: string;
  allDay: boolean;
  /** UTC instants (ISO 8601). For all-day events these are local midnight. */
  startISO: string;
  endISO: string;
  /** 'YYYY-MM-DDTHH:mm' in the calendar time zone, or 'YYYY-MM-DD' for all-day events. */
  startLocal: string;
  endLocal: string;
  timeZone: string;
  location?: string;
  attendeesCount: number;
  /** The authenticated user's RSVP, if they are an attendee. */
  selfResponseStatus?: string;
  isRecurringInstance: boolean;
  status?: string;
  /** Last-modified timestamp from Google; used to detect concurrent edits. */
  updated?: string;
  htmlLink?: string;
}

export interface EventChanges {
  title?: string;
  description?: string;
  location?: string;
  /** 'YYYY-MM-DDTHH:mm' in the calendar time zone. Always set together with endLocal. */
  startLocal?: string;
  endLocal?: string;
}

export interface NewEventInput {
  title: string;
  description?: string;
  location?: string;
  allDay: boolean;
  /** 'YYYY-MM-DDTHH:mm' (timed) or 'YYYY-MM-DD' (all-day). */
  startLocal: string;
  /** 'YYYY-MM-DDTHH:mm' (timed) or 'YYYY-MM-DD' inclusive last day (all-day). */
  endLocal: string;
}

export type CalendarOperation =
  | { kind: 'create'; create: NewEventInput; conflicts?: CalendarEventView[] }
  | { kind: 'update'; eventId: string; before: CalendarEventView; changes: EventChanges; conflicts?: CalendarEventView[] }
  | { kind: 'delete'; eventId: string; before: CalendarEventView };

export interface OperationResult {
  ok: boolean;
  error?: string;
  event?: CalendarEventView;
}

export type ActionState =
  | 'pending'
  | 'applied'
  | 'partial'
  | 'failed'
  | 'cancelled'
  | 'superseded'
  | 'expired';

export interface TimesheetEntry {
  eventId: string;
  /** 'YYYY-MM-DD' in the calendar time zone (date the event starts). */
  date: string;
  startISO: string;
  endISO: string;
  startTime: string; // 'HH:mm'
  endTime: string; // 'HH:mm'
  durationMinutes: number;
  originalTitle: string;
  originalDescription: string;
  activity: string;
  description: string;
  project: string;
  needsClarification: boolean;
  clarificationNote?: string;
  likelyPersonal: boolean;
  included: boolean;
  /** IDs of other entries whose time ranges overlap this one. */
  overlapsWith: string[];
}

export interface TimesheetData {
  startDate: string;
  endDate: string;
  timeZone: string;
  groupBy: 'date' | 'project';
  entries: TimesheetEntry[];
  excluded: { eventId: string; title: string; reason: string }[];
  summary: string;
  generatedAt: string;
  truncated: boolean;
}

export type ChatAttachment =
  | { type: 'events'; heading: string; events: CalendarEventView[] }
  | {
      type: 'description_proposal';
      actionId: string;
      event: CalendarEventView;
      original: string;
      improved: string;
      status: 'ok' | 'needs_more_info';
      questions: string[];
      instructions: string;
      additionalContext?: string;
      state: ActionState;
      appliedDescription?: string;
    }
  | {
      type: 'action_proposal';
      actionId: string;
      operations: CalendarOperation[];
      state: ActionState;
      results?: OperationResult[];
    }
  | { type: 'timesheet'; timesheet: TimesheetData };

export interface ChatMessageView {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  attachments?: ChatAttachment[];
  createdAt: string;
  /** Present on user messages sent with an event selected in the UI. */
  selectedEvent?: { id: string; title: string };
  isError?: boolean;
}

export type GoogleConnectionStatus = 'connected' | 'not_connected' | 'reauth_required';

export interface ChatResponse {
  conversationId: string;
  userMessage: ChatMessageView;
  reply: ChatMessageView;
  google: { status: GoogleConnectionStatus; message?: string };
}

/** Error payload returned by AI and calendar API routes. */
export interface ApiErrorBody {
  error: string;
  code?: string;
  needsReauth?: boolean;
  retryAfterSeconds?: number;
}
