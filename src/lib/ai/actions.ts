/**
 * Pending calendar actions proposed by the AI assistant.
 *
 * This module is the ONLY place where AI-originated changes are written to
 * Google Calendar, and it only runs when the owning user confirms a proposal
 * through POST /api/ai/actions/[actionId]. The model itself can never trigger
 * execution.
 */
import mongoose from 'mongoose';
import connectDB from '@/lib/mongodb';
import AiConversation from '@/lib/models/AiConversation';
import AiPendingAction, { type IAiPendingAction } from '@/lib/models/AiPendingAction';
import Log from '@/lib/models/Log';
import {
  CalendarApiError,
  CalendarAuthError,
  eventLocalDate,
  GoogleCalendarService,
} from '@/lib/calendar/google-calendar';
import { aiConfig } from './config';
import type { ActionState, CalendarEventView, CalendarOperation, ChatAttachment, OperationResult } from '@/types/ai';

const oid = (id: string) => new mongoose.Types.ObjectId(id);

export class ActionError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'ActionError';
  }
}

export async function createPendingAction(params: {
  actionId?: string;
  userId: string;
  conversationId?: string;
  kind: IAiPendingAction['kind'];
  operations: CalendarOperation[];
}): Promise<string> {
  await connectDB();
  const doc = await AiPendingAction.create({
    _id: params.actionId ? oid(params.actionId) : new mongoose.Types.ObjectId(),
    userId: oid(params.userId),
    conversationId: params.conversationId ? oid(params.conversationId) : undefined,
    kind: params.kind,
    operations: params.operations,
    status: 'pending',
    expiresAt: new Date(Date.now() + aiConfig.pendingActionTtlMinutes * 60_000),
  });
  return doc._id.toString();
}

/** Patches the stored chat attachment tied to an action so reloaded chats show the right state. */
export async function updateDisplayAttachment(
  conversationId: string | undefined,
  userId: string,
  actionId: string,
  patch: Record<string, unknown>
): Promise<void> {
  if (!conversationId || Object.keys(patch).length === 0) return;
  const $set = Object.fromEntries(
    Object.entries(patch).map(([key, value]) => [`display.$[m].attachments.$[a].${key}`, value])
  );
  await AiConversation.collection.updateOne(
    { _id: oid(conversationId), userId: oid(userId) },
    { $set },
    { arrayFilters: [{ 'm.attachments.actionId': actionId }, { 'a.actionId': actionId }] }
  );
}

/** Records a factual note that the model receives with the user's next message. */
export async function addAppNote(conversationId: string | undefined, userId: string, note: string): Promise<void> {
  if (!conversationId) return;
  await AiConversation.updateOne(
    { _id: conversationId, userId },
    { $push: { appNotes: { $each: [note], $slice: -10 } } }
  );
}

/** Marks older pending description drafts for the same event as superseded. */
export async function supersedeDescriptionProposals(params: {
  userId: string;
  conversationId?: string;
  eventId: string;
  exceptActionId?: string;
}): Promise<void> {
  if (!params.conversationId) return;
  const stale = await AiPendingAction.find({
    userId: params.userId,
    conversationId: params.conversationId,
    kind: 'description_update',
    status: 'pending',
    'operations.eventId': params.eventId,
    ...(params.exceptActionId ? { _id: { $ne: params.exceptActionId } } : {}),
  }).select('_id');
  for (const action of stale) {
    await AiPendingAction.updateOne({ _id: action._id, status: 'pending' }, { $set: { status: 'superseded' } });
    await updateDisplayAttachment(params.conversationId, params.userId, action._id.toString(), { state: 'superseded' });
  }
}

/**
 * Keeps already-synced Daily Time Log entries consistent with calendar changes,
 * without creating duplicates (entries are keyed by the Google event ID).
 */
async function syncLocalLog(userId: string, eventId: string, event: CalendarEventView | null): Promise<void> {
  try {
    const pulled = await Log.updateMany(
      { userId, 'entries.sourceId': eventId },
      { $pull: { entries: { type: 'calendar', sourceId: eventId } } }
    );
    if (!event || event.allDay) return;
    const wasSynced = pulled.modifiedCount > 0;
    await Log.updateOne(
      // Only touch days the user has already synced (or that held this event).
      { userId, date: eventLocalDate(event), ...(wasSynced ? {} : { 'entries.type': 'calendar' }) },
      {
        $push: {
          entries: {
            $each: [
              {
                type: 'calendar',
                startTime: event.startISO,
                endTime: event.endISO,
                title: event.title,
                description: event.description,
                sourceId: event.id,
              },
            ],
            $sort: { startTime: 1 },
          },
        },
      }
    );
  } catch (error) {
    // The calendar change succeeded; a stale local log is fixed by the next sync.
    console.error('[ai-actions] local log sync failed:', (error as Error).message);
  }
}

function describeOperation(op: CalendarOperation): string {
  if (op.kind === 'create') return `create event at ${op.create.startLocal}`;
  if (op.kind === 'delete') return `delete event ${op.eventId}`;
  return `update event ${op.eventId} (${Object.keys(op.changes).join(', ')})`;
}

export interface ExecuteActionResult {
  actionId: string;
  state: ActionState;
  results?: OperationResult[];
  needsReauth?: boolean;
  message: string;
}

export async function resolveAction(params: {
  userId: string;
  actionId: string;
  decision: 'confirm' | 'cancel';
  descriptionOverride?: string;
}): Promise<ExecuteActionResult> {
  const { userId, actionId } = params;
  await connectDB();

  // Atomically claim the action so it can only be executed once.
  const action = await AiPendingAction.findOneAndUpdate(
    { _id: actionId, userId, status: 'pending' },
    { $set: { status: params.decision === 'cancel' ? 'cancelled' : 'executing' } },
    { new: true }
  );
  if (!action) {
    const existing = await AiPendingAction.findOne({ _id: actionId, userId }).select('status');
    if (!existing) throw new ActionError(404, 'This proposal was not found.');
    throw new ActionError(409, `This proposal is already ${existing.status}.`);
  }
  const conversationId = action.conversationId?.toString();

  if (params.decision === 'cancel') {
    await updateDisplayAttachment(conversationId, userId, actionId, { state: 'cancelled' });
    await addAppNote(conversationId, userId, `The user cancelled proposal ${actionId}. No calendar changes were made.`);
    return { actionId, state: 'cancelled', message: 'Proposal cancelled. No changes were made.' };
  }

  if (action.expiresAt.getTime() < Date.now()) {
    action.status = 'expired';
    await action.save();
    await updateDisplayAttachment(conversationId, userId, actionId, { state: 'expired' });
    throw new ActionError(410, 'This proposal has expired. Please ask the assistant again.');
  }

  if (params.descriptionOverride !== undefined && action.kind !== 'description_update') {
    action.status = 'pending';
    await action.save();
    throw new ActionError(400, 'Edited descriptions can only be applied to description proposals.');
  }

  let calendar: GoogleCalendarService;
  try {
    calendar = await GoogleCalendarService.forUser(userId);
  } catch (error) {
    // Leave the proposal pending so the user can retry after reconnecting Google.
    action.status = 'pending';
    await action.save();
    throw error;
  }

  const results: OperationResult[] = [];
  let needsReauth = false;
  let appliedDescription: string | undefined;

  for (const op of action.operations) {
    if (needsReauth) {
      results.push({ ok: false, error: 'Skipped: Google access needs to be renewed.' });
      continue;
    }
    try {
      if (op.kind === 'create') {
        const event = await calendar.createEvent(op.create);
        await syncLocalLog(userId, event.id, event);
        results.push({ ok: true, event });
        continue;
      }

      // Re-read the event and refuse to overwrite changes made after the proposal.
      const current = await calendar.getEvent(op.eventId);
      if (op.before.updated && current.updated && current.updated !== op.before.updated) {
        results.push({
          ok: false,
          error: 'The event was changed in Google Calendar after this proposal was made. Please ask again.',
        });
        continue;
      }

      if (op.kind === 'delete') {
        await calendar.deleteEvent(op.eventId);
        await syncLocalLog(userId, op.eventId, null);
        results.push({ ok: true });
      } else {
        const changes = { ...op.changes };
        if (params.descriptionOverride !== undefined) changes.description = params.descriptionOverride;
        const event = await calendar.patchEvent(op.eventId, changes, current.allDay);
        if (changes.description !== undefined) appliedDescription = event.description;
        await syncLocalLog(userId, event.id, event);
        results.push({ ok: true, event });
      }
    } catch (error) {
      if (error instanceof CalendarAuthError) {
        needsReauth = true;
        results.push({ ok: false, error: error.message });
      } else if (error instanceof CalendarApiError) {
        results.push({ ok: false, error: error.message });
      } else {
        console.error('[ai-actions] operation failed', error);
        results.push({ ok: false, error: 'Unexpected error while updating Google Calendar.' });
      }
    }
  }

  const okCount = results.filter((r) => r.ok).length;
  const state: ActionState = okCount === results.length ? 'applied' : okCount === 0 ? 'failed' : 'partial';
  action.status = state;
  action.results = results;
  await action.save();

  const attachmentPatch: Partial<Extract<ChatAttachment, { type: 'description_proposal' }>> & { results?: OperationResult[] } = {
    state,
    results,
  };
  if (appliedDescription !== undefined) attachmentPatch.appliedDescription = appliedDescription;
  await updateDisplayAttachment(conversationId, userId, actionId, attachmentPatch);

  const outcome = action.operations
    .map((op, i) => `${describeOperation(op)}: ${results[i].ok ? 'applied' : `failed (${results[i].error})`}`)
    .join('; ');
  await addAppNote(conversationId, userId, `The user confirmed proposal ${actionId}. Results: ${outcome}.`);

  const message =
    state === 'applied'
      ? `Google Calendar updated successfully (${okCount} change${okCount === 1 ? '' : 's'}).`
      : state === 'partial'
        ? `${okCount} of ${results.length} changes were applied. See details for failures.`
        : 'No changes could be applied. See details below.';

  return { actionId, state, results, needsReauth, message };
}
