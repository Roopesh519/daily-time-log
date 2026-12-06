/**
 * Orchestrates one user turn of the AI Timesheet Assistant:
 * model ↔ tool loop, conversation persistence and proposal batching.
 */
import { randomUUID } from 'crypto';
import mongoose from 'mongoose';
import type { Content, Part } from '@google/genai';
import AiConversation, { type IAiConversation } from '@/lib/models/AiConversation';
import { CalendarAuthError, GoogleCalendarService } from '@/lib/calendar/google-calendar';
import { getWeekday, isValidTimeZone, toLocalDate, toLocalTime } from '@/lib/calendar/timezone';
import { aiConfig } from './config';
import { generateToolTurn, type ModelSession } from './gemini';
import { APP_NOTE_PREFIX, buildAssistantSystemPrompt } from './prompts';
import { executeToolCall, toolDeclarations, type ToolContext } from './tools';
import { createPendingAction } from './actions';
import type { ChatMessageView, ChatResponse, GoogleConnectionStatus } from '@/types/ai';

const isUserText = (c: Content) =>
  c.role === 'user' && Boolean(c.parts?.some((p) => typeof p.text === 'string')) && !c.parts?.some((p) => p.functionResponse);

const toPlain = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** Keeps the most recent history, always starting at a plain user message so call/response pairs stay intact. */
function trimHistory(contents: Content[], max: number): Content[] {
  if (contents.length <= max) return contents;
  let start = contents.length - max;
  while (start < contents.length && !isUserText(contents[start])) start++;
  return contents.slice(start);
}

export async function runAssistantTurn(params: {
  userId: string;
  userName?: string;
  conversation: IAiConversation;
  message: string;
  selectedEvent?: { id: string; title: string };
  clientTimeZone?: string;
}): Promise<ChatResponse> {
  const { userId, conversation } = params;
  const conversationId = conversation._id.toString();

  // Google Calendar access (optional: the assistant still answers without it).
  let calendar: GoogleCalendarService | null = null;
  let googleStatus: GoogleConnectionStatus = 'connected';
  let googleMessage: string | undefined;
  try {
    calendar = await GoogleCalendarService.forUser(userId, { fallbackTimeZone: params.clientTimeZone });
  } catch (error) {
    if (!(error instanceof CalendarAuthError)) throw error;
    googleStatus = error.code === 'NOT_CONNECTED' ? 'not_connected' : 'reauth_required';
    googleMessage = error.message;
  }

  const timeZone = calendar?.timeZone ?? (isValidTimeZone(params.clientTimeZone) ? params.clientTimeZone : 'UTC');
  const now = new Date();
  const systemInstruction = buildAssistantSystemPrompt({
    userName: params.userName,
    timeZone,
    nowLocalDate: toLocalDate(now, timeZone),
    nowLocalTime: toLocalTime(now, timeZone),
    weekday: getWeekday(now, timeZone),
    googleConnected: Boolean(calendar),
    googleStatusMessage: googleMessage,
  });

  // Compose the user turn: app notes (e.g. confirmations since last turn), UI selection, then the message.
  const lines = [
    ...conversation.appNotes.map((note) => `${APP_NOTE_PREFIX} ${note}`),
    params.selectedEvent
      ? `${APP_NOTE_PREFIX} The user selected the calendar event with ID "${params.selectedEvent.id}" in the app. "This event" refers to it.`
      : '',
    params.message,
  ].filter(Boolean);
  const contents: Content[] = [...(conversation.contents ?? []), { role: 'user', parts: [{ text: lines.join('\n') }] }];

  const ctx: ToolContext = {
    userId,
    conversationId,
    calendar,
    calendarUnavailableReason: googleMessage,
    timeZone,
    attachments: [],
    pendingOperations: [],
    batchActionId: new mongoose.Types.ObjectId().toString(),
    descriptionImprovements: 0,
    timesheets: 0,
    deadline: Date.now() + aiConfig.turnBudgetMs,
  };

  let replyText = '';
  let finished = false;
  const modelSession: ModelSession = {};
  for (let step = 0; step < aiConfig.maxToolSteps; step++) {
    // Out of time after some tool work: reply with what we have instead of failing.
    if (step > 0 && ctx.deadline - Date.now() < 8_000) break;
    const turn = await generateToolTurn({
      systemInstruction,
      contents,
      functionDeclarations: toolDeclarations,
      deadline: ctx.deadline,
      session: modelSession,
    });
    contents.push(turn.content);

    if (turn.functionCalls.length === 0) {
      replyText = turn.text;
      finished = true;
      break;
    }

    const responseParts: Part[] = [];
    for (const call of turn.functionCalls) {
      const response = await executeToolCall(call, ctx);
      responseParts.push({ functionResponse: { id: call.id, name: call.name, response } });
    }
    contents.push({ role: 'user', parts: responseParts });
  }

  if (!finished) {
    replyText =
      'I could not finish this request in one go. Here is what I have so far. Please narrow the request or ask me to continue.';
    contents.push({ role: 'model', parts: [{ text: replyText }] });
  }

  // Persist queued write operations as ONE proposal so bulk changes are confirmed together.
  if (ctx.pendingOperations.length > 0) {
    await createPendingAction({
      actionId: ctx.batchActionId,
      userId,
      conversationId,
      kind: 'calendar_changes',
      operations: ctx.pendingOperations,
    });
    ctx.attachments.push({
      type: 'action_proposal',
      actionId: ctx.batchActionId,
      operations: ctx.pendingOperations,
      state: 'pending',
    });
  }

  if (ctx.authError) {
    googleStatus = ctx.authError.code === 'NOT_CONNECTED' ? 'not_connected' : 'reauth_required';
    googleMessage = ctx.authError.message;
  }

  const createdAt = new Date().toISOString();
  const userMessage: ChatMessageView = {
    id: randomUUID(),
    role: 'user',
    text: params.message,
    createdAt,
    selectedEvent: params.selectedEvent,
  };
  const reply: ChatMessageView = {
    id: randomUUID(),
    role: 'assistant',
    text: replyText || (ctx.attachments.length ? 'Here are the results.' : 'Done.'),
    attachments: ctx.attachments.length ? ctx.attachments : undefined,
    createdAt: new Date().toISOString(),
  };

  const display = [...(conversation.display ?? []), userMessage, reply].slice(-aiConfig.maxDisplayMessages);
  await AiConversation.updateOne(
    { _id: conversation._id, userId },
    {
      $set: {
        // JSON round-trip drops undefined fields (the driver would store them as null).
        contents: toPlain(trimHistory(contents, aiConfig.maxHistoryContents)),
        display: toPlain(display),
        lastActiveAt: new Date(),
      },
      // Remove only the notes consumed this turn; notes added meanwhile are kept.
      $pullAll: { appNotes: conversation.appNotes },
    }
  );

  return {
    conversationId,
    userMessage,
    reply,
    google: { status: googleStatus, message: googleMessage },
  };
}
