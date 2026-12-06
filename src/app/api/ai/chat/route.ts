import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { z } from 'zod';
import connectDB from '@/lib/mongodb';
import AiConversation from '@/lib/models/AiConversation';
import AiPendingAction from '@/lib/models/AiPendingAction';
import { aiConfig } from '@/lib/ai/config';
import { runAssistantTurn } from '@/lib/ai/assistant';
import { enforceAiRateLimit, errorResponse, HttpError, parseBody, requireUser } from '@/lib/ai/http';
import { sanitiseText } from '@/lib/text';

export const runtime = 'nodejs';
export const maxDuration = 60;

const objectId = z.string().refine((v) => mongoose.isValidObjectId(v), 'invalid id');

const postSchema = z.object({
  conversationId: objectId.optional(),
  message: z.string().trim().min(1, 'message is required').max(aiConfig.maxUserMessageLength),
  selectedEvent: z
    .object({ id: z.string().min(1).max(1024).regex(/^[^\s/?#]+$/), title: z.string().max(300) })
    .optional(),
  timeZone: z.string().max(64).optional(),
});

async function loadConversation(userId: string, conversationId: string) {
  const conversation = await AiConversation.findOne({ _id: conversationId, userId });
  if (!conversation) throw new HttpError(404, 'Conversation not found.', 'NOT_FOUND');
  return conversation;
}

/** Send a message to the assistant. */
export async function POST(request: NextRequest) {
  try {
    const user = await requireUser();
    const body = await parseBody(request, postSchema);
    await connectDB();
    await enforceAiRateLimit(user.id);

    const conversation = body.conversationId
      ? await loadConversation(user.id, body.conversationId)
      : await AiConversation.create({ userId: user.id });

    const result = await runAssistantTurn({
      userId: user.id,
      userName: user.name,
      conversation,
      message: sanitiseText(body.message, aiConfig.maxUserMessageLength),
      selectedEvent: body.selectedEvent
        ? { id: body.selectedEvent.id, title: sanitiseText(body.selectedEvent.title, 300) }
        : undefined,
      clientTimeZone: body.timeZone,
    });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}

/** Restore a conversation's messages (e.g. after a page reload). */
export async function GET(request: NextRequest) {
  try {
    const user = await requireUser();
    const conversationId = objectId.parse(request.nextUrl.searchParams.get('conversationId'));
    await connectDB();
    const conversation = await loadConversation(user.id, conversationId);

    // Reflect expiry of proposals that were never confirmed.
    const display = conversation.display;
    const pendingIds = display.flatMap((m) =>
      (m.attachments ?? []).flatMap((a) => ('actionId' in a && a.state === 'pending' ? [a.actionId] : []))
    );
    if (pendingIds.length) {
      const expired = await AiPendingAction.find({
        _id: { $in: pendingIds },
        userId: user.id,
        $or: [{ status: { $ne: 'pending' } }, { expiresAt: { $lt: new Date() } }],
      }).select('_id status');
      const stateById = new Map(expired.map((a) => [a._id.toString(), a.status === 'pending' ? 'expired' : a.status]));
      for (const message of display) {
        for (const attachment of message.attachments ?? []) {
          if ('actionId' in attachment && stateById.has(attachment.actionId)) {
            attachment.state = stateById.get(attachment.actionId) as typeof attachment.state;
          }
        }
      }
    }

    return NextResponse.json({ conversationId, messages: display });
  } catch (error) {
    return errorResponse(error);
  }
}

/** Delete a conversation and cancel its open proposals. */
export async function DELETE(request: NextRequest) {
  try {
    const user = await requireUser();
    const conversationId = objectId.parse(request.nextUrl.searchParams.get('conversationId'));
    await connectDB();
    await AiPendingAction.updateMany(
      { userId: user.id, conversationId, status: 'pending' },
      { $set: { status: 'cancelled' } }
    );
    await AiConversation.deleteOne({ _id: conversationId, userId: user.id });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
