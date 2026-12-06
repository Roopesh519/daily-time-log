import AiRateLimit from '@/lib/models/AiRateLimit';
import connectDB from '@/lib/mongodb';
import { aiConfig } from './config';

export interface RateLimitResult {
  ok: boolean;
  retryAfterSeconds?: number;
}

async function hit(key: string, expiresAt: Date): Promise<number> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const doc = await AiRateLimit.findOneAndUpdate(
        { key },
        { $inc: { count: 1 }, $setOnInsert: { expiresAt } },
        { upsert: true, new: true }
      );
      return doc.count;
    } catch (error) {
      // Concurrent upsert on the unique key: retry once.
      if ((error as { code?: number }).code !== 11000 || attempt > 0) throw error;
    }
  }
  return Infinity;
}

/**
 * Per-user fixed-window limits for AI endpoints, stored in MongoDB so they hold
 * across serverless instances.
 */
export async function checkAiRateLimit(userId: string): Promise<RateLimitResult> {
  await connectDB();
  const now = Date.now();
  const minuteWindow = Math.floor(now / 60_000);
  const dayWindow = Math.floor(now / 86_400_000);

  const minuteCount = await hit(`ai:${userId}:m:${minuteWindow}`, new Date((minuteWindow + 1) * 60_000 + 60_000));
  if (minuteCount > aiConfig.rateLimitPerMinute) {
    return { ok: false, retryAfterSeconds: Math.ceil(((minuteWindow + 1) * 60_000 - now) / 1000) };
  }
  const dayCount = await hit(`ai:${userId}:d:${dayWindow}`, new Date((dayWindow + 1) * 86_400_000 + 60_000));
  if (dayCount > aiConfig.rateLimitPerDay) {
    return { ok: false, retryAfterSeconds: Math.ceil(((dayWindow + 1) * 86_400_000 - now) / 1000) };
  }
  return { ok: true };
}
