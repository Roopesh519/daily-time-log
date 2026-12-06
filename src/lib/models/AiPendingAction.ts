import mongoose, { Schema, Document } from 'mongoose';
import type { ActionState, CalendarOperation, OperationResult } from '@/types/ai';

/**
 * A calendar change proposed by the AI assistant. Nothing is written to Google
 * Calendar until the owning user explicitly confirms the action in the UI.
 */
export interface IAiPendingAction extends Document<mongoose.Types.ObjectId> {
  userId: mongoose.Types.ObjectId;
  conversationId?: mongoose.Types.ObjectId;
  kind: 'calendar_changes' | 'description_update';
  operations: CalendarOperation[];
  status: ActionState | 'executing';
  results?: OperationResult[];
  /** Confirmation is refused after this time. */
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const AiPendingActionSchema = new Schema<IAiPendingAction>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    conversationId: { type: Schema.Types.ObjectId, ref: 'AiConversation' },
    kind: { type: String, enum: ['calendar_changes', 'description_update'], required: true },
    operations: { type: Schema.Types.Mixed, required: true },
    status: {
      type: String,
      enum: ['pending', 'executing', 'applied', 'partial', 'failed', 'cancelled', 'superseded', 'expired'],
      default: 'pending',
    },
    results: { type: Schema.Types.Mixed, default: undefined },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

// Keep an audit trail for 7 days, then remove.
AiPendingActionSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });

export default (mongoose.models.AiPendingAction as mongoose.Model<IAiPendingAction>) ||
  mongoose.model<IAiPendingAction>('AiPendingAction', AiPendingActionSchema);
