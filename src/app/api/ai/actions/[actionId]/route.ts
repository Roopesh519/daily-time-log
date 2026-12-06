import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';
import { z } from 'zod';
import { resolveAction } from '@/lib/ai/actions';
import { MAX_DESCRIPTION_LENGTH } from '@/lib/ai/description';
import { errorResponse, HttpError, parseBody, requireUser } from '@/lib/ai/http';
import { sanitiseText } from '@/lib/text';

export const runtime = 'nodejs';
export const maxDuration = 60;

const bodySchema = z.object({
  decision: z.enum(['confirm', 'cancel']),
  /** Only for description proposals: the (possibly user-edited) text to apply. */
  description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
});

/**
 * Confirm or cancel an AI-proposed calendar change. This is the only route
 * that applies AI-originated changes to Google Calendar, and it requires an
 * explicit user decision.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ actionId: string }> }) {
  try {
    const user = await requireUser();
    const { actionId } = await params;
    if (!mongoose.isValidObjectId(actionId)) throw new HttpError(400, 'Invalid proposal id.');
    const body = await parseBody(request, bodySchema);

    const result = await resolveAction({
      userId: user.id,
      actionId,
      decision: body.decision,
      descriptionOverride: body.description !== undefined ? sanitiseText(body.description, MAX_DESCRIPTION_LENGTH) : undefined,
    });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error);
  }
}
