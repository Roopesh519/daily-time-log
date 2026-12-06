import mongoose, { Schema, Document } from 'mongoose';
import type { Content } from '@google/genai';
import type { ChatMessageView } from '@/types/ai';

/**
 * Server-side AI assistant conversation. `contents` is the raw Gemini history
 * (including function calls/responses and thought signatures) so follow-up
 * prompts keep their context; `display` is what the chat UI renders.
 */
export interface IAiConversation extends Document<mongoose.Types.ObjectId> {
  userId: mongoose.Types.ObjectId;
  contents: Content[];
  display: ChatMessageView[];
  /** Factual notes about UI actions (confirmations etc.) passed to the model on the next turn. */
  appNotes: string[];
  lastActiveAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const AiConversationSchema = new Schema<IAiConversation>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    contents: { type: Schema.Types.Mixed, default: () => [] },
    display: { type: Schema.Types.Mixed, default: () => [] },
    appNotes: { type: [String], default: [] },
    lastActiveAt: { type: Date, default: Date.now },
  },
  { timestamps: true, minimize: false }
);

// Conversations expire 7 days after the last activity.
AiConversationSchema.index({ lastActiveAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });

export default (mongoose.models.AiConversation as mongoose.Model<IAiConversation>) ||
  mongoose.model<IAiConversation>('AiConversation', AiConversationSchema);
