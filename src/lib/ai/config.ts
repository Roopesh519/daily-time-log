/**
 * Central configuration for the AI Timesheet Assistant. Server-only.
 * The model is configurable via GEMINI_MODEL; nothing else hardcodes a model name.
 */

const intFromEnv = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
};

export const aiConfig = {
  /** Any Gemini model that supports function calling and structured output. */
  model: process.env.GEMINI_MODEL || 'gemini-3.5-flash',
  /**
   * Used automatically when the primary model is out of quota, overloaded or
   * hanging. Models have separate quotas. Set GEMINI_FALLBACK_MODEL=none to disable.
   */
  fallbackModel:
    process.env.GEMINI_FALLBACK_MODEL === 'none' ? undefined : process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite',
  /** Max model ↔ tool round trips per user message. */
  maxToolSteps: 6,
  /** Max improve_event_description calls per user message (each costs one extra model call). */
  maxDescriptionImprovementsPerTurn: 5,
  maxTimesheetDays: 31,
  maxTimesheetEvents: 200,
  /** Raw Gemini history entries kept per conversation. */
  maxHistoryContents: 60,
  maxDisplayMessages: 100,
  maxUserMessageLength: 4000,
  /** Per Gemini attempt (normal responses take 2–8 s; longer usually means a hung request worth retrying). */
  requestTimeoutMs: intFromEnv('GEMINI_REQUEST_TIMEOUT_MS', 20_000),
  /** Total time for all model calls in one request, so it fits the route's 60 s limit. */
  turnBudgetMs: 52_000,
  /** Minutes a proposed calendar change remains confirmable. */
  pendingActionTtlMinutes: 60,
  rateLimitPerMinute: intFromEnv('AI_RATE_LIMIT_PER_MINUTE', 10),
  rateLimitPerDay: intFromEnv('AI_RATE_LIMIT_PER_DAY', 300),
} as const;

export function getGeminiApiKey(): string | undefined {
  return process.env.GEMINI_API_KEY || undefined;
}
