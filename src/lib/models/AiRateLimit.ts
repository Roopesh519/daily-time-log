import mongoose, { Schema, Document } from 'mongoose';

/** Fixed-window request counters for AI endpoints (shared across server instances). */
export interface IAiRateLimit extends Document {
  key: string;
  count: number;
  expiresAt: Date;
}

const AiRateLimitSchema = new Schema<IAiRateLimit>({
  key: { type: String, required: true, unique: true },
  count: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true },
});

AiRateLimitSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default (mongoose.models.AiRateLimit as mongoose.Model<IAiRateLimit>) ||
  mongoose.model<IAiRateLimit>('AiRateLimit', AiRateLimitSchema);
