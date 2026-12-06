/**
 * Reusable Gemini service layer (server-only). Wraps @google/genai with
 * timeouts, a single retry for transient failures, typed errors, and
 * structured-output parsing validated with Zod.
 */
import {
  ApiError,
  FunctionCallingConfigMode,
  GoogleGenAI,
  type Content,
  type FunctionCall,
  type FunctionDeclaration,
  type GenerateContentConfig,
  type GenerateContentResponse,
} from '@google/genai';
import type { ZodType } from 'zod';
import { aiConfig, getGeminiApiKey } from './config';

export type AiErrorCode = 'AI_NOT_CONFIGURED' | 'AI_RATE_LIMITED' | 'AI_UNAVAILABLE' | 'AI_BAD_RESPONSE' | 'AI_BLOCKED';

export class AiServiceError extends Error {
  constructor(public code: AiErrorCode, public status: number, message: string) {
    super(message);
    this.name = 'AiServiceError';
  }
}

let client: GoogleGenAI | null = null;

function getClient(): GoogleGenAI {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new AiServiceError('AI_NOT_CONFIGURED', 503, 'The AI assistant is not configured (GEMINI_API_KEY is missing).');
  }
  if (!client) client = new GoogleGenAI({ apiKey });
  return client;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const MIN_ATTEMPT_MS = 4_000;
/** Documented placeholder that tells Gemini to skip thought-signature validation (used when switching models). */
const SKIP_SIGNATURE = 'skip_thought_signature_validator';

/** Per server instance: while set, skip the primary model (e.g. its daily quota is exhausted). */
let primaryUnavailableUntil = 0;

/** Model used for the rest of a chat turn once chosen, so one turn never mixes models mid-way. */
export interface ModelSession {
  model?: string;
}

function retryAfterSeconds(error: unknown): number | undefined {
  const message = (error as Error).message ?? '';
  const value = Number((/retry in ([\d.]+)s/i.exec(message) ?? /"retryDelay"\s*:\s*"([\d.]+)s"/.exec(message))?.[1]);
  return Number.isFinite(value) ? value : undefined;
}

/** Thought signatures are model-specific; neutralise them when another model continues the conversation. */
function forModel(contents: Content[], model: string): Content[] {
  if (model === aiConfig.model) return contents;
  return contents.map((content) =>
    content.parts?.some((part) => part.thoughtSignature)
      ? { ...content, parts: content.parts.map((part) => (part.thoughtSignature ? { ...part, thoughtSignature: SKIP_SIGNATURE } : part)) }
      : content
  );
}

/**
 * Calls Gemini with a per-attempt timeout. Hung, overloaded (503) or
 * out-of-quota (429) calls are retried once and, when configured, moved to
 * the fallback model (which has its own quota). All attempts respect
 * `deadline` (epoch ms) so a whole chat turn stays within the route limit.
 */
async function callModel(
  contents: Content[],
  config: GenerateContentConfig,
  deadline: number = Date.now() + aiConfig.turnBudgetMs,
  session: ModelSession = {}
): Promise<GenerateContentResponse> {
  const ai = getClient();
  const { model: primary, fallbackModel: fallback } = aiConfig;
  let model = session.model ?? (fallback && Date.now() < primaryUnavailableUntil ? fallback : primary);
  const maxAttempts = 3;

  for (let attempt = 1; ; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining < MIN_ATTEMPT_MS) {
      throw new AiServiceError('AI_UNAVAILABLE', 504, 'The AI service is responding slowly right now. Please try again.');
    }
    const startedAt = Date.now();
    try {
      const response = await ai.models.generateContent({
        model,
        contents: forModel(contents, model),
        config: { ...config, abortSignal: AbortSignal.timeout(Math.min(aiConfig.requestTimeoutMs, remaining)) },
      });
      const elapsed = Date.now() - startedAt;
      if (elapsed > 10_000 || attempt > 1 || model !== primary) {
        console.warn('[gemini] response', { model, attempt, elapsedMs: elapsed });
      }
      session.model = model;
      return response;
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 0;
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      const canFallback = Boolean(fallback) && model !== fallback;
      console.warn('[gemini] attempt failed', {
        model,
        attempt,
        status,
        timedOut,
        elapsedMs: Date.now() - startedAt,
        message: (error as Error).message?.slice(0, 300),
      });

      if (attempt < maxAttempts) {
        if (status === 429) {
          const wait = retryAfterSeconds(error);
          if (canFallback) {
            // Daily quotas give no short retry hint: avoid the primary for a while.
            primaryUnavailableUntil = Date.now() + (wait !== undefined && wait <= 120 ? wait * 1000 : 15 * 60_000);
            model = fallback!;
            continue;
          }
          if (wait !== undefined && wait <= 25 && deadline - Date.now() > wait * 1000 + MIN_ATTEMPT_MS) {
            await sleep(wait * 1000 + 250);
            continue;
          }
        } else if (timedOut || status === 0 || status >= 500) {
          if (canFallback && (timedOut || status === 503)) {
            // Overloaded or hanging: switch to the fallback model immediately.
            primaryUnavailableUntil = Date.now() + 60_000;
            model = fallback!;
            continue;
          }
          if (attempt === 1) {
            // No fallback available (or a non-overload error): retry the same model once.
            await sleep(timedOut ? 0 : 1_000);
            continue;
          }
        }
      }

      if (timedOut) {
        throw new AiServiceError('AI_UNAVAILABLE', 504, 'The AI service is responding slowly right now. Please try again.');
      }
      if (status === 503) {
        throw new AiServiceError('AI_UNAVAILABLE', 503, 'The AI model is overloaded right now. Please try again shortly.');
      }
      if (status === 429) {
        throw new AiServiceError(
          'AI_RATE_LIMITED',
          429,
          'The Gemini API quota for this key is used up (the free tier has small per-minute and per-day limits). Try again later, or enable billing on the API key.'
        );
      }
      if (status === 400 || status === 404) {
        throw new AiServiceError('AI_UNAVAILABLE', 502, 'The AI request was rejected. Check that GEMINI_MODEL names a supported model.');
      }
      if (status === 401 || status === 403) {
        throw new AiServiceError('AI_NOT_CONFIGURED', 503, 'The AI service rejected the API key. Check GEMINI_API_KEY.');
      }
      throw new AiServiceError('AI_UNAVAILABLE', 502, 'The AI service is temporarily unavailable. Please try again.');
    }
  }
}

function assertNotBlocked(response: GenerateContentResponse) {
  const candidate = response.candidates?.[0];
  if (response.promptFeedback?.blockReason || candidate?.finishReason === 'SAFETY' || candidate?.finishReason === 'PROHIBITED_CONTENT') {
    throw new AiServiceError('AI_BLOCKED', 422, 'The AI declined to respond to this request. Please rephrase it.');
  }
}

export interface ToolTurnResult {
  /** The model's content, appended verbatim to history (preserves thought signatures). */
  content: Content;
  functionCalls: FunctionCall[];
  text: string;
}

/** One step of a function-calling conversation. */
export async function generateToolTurn(params: {
  systemInstruction: string;
  contents: Content[];
  functionDeclarations: FunctionDeclaration[];
  temperature?: number;
  /** Epoch ms by which the call must finish. */
  deadline?: number;
  /** Keeps one model for the whole chat turn. */
  session?: ModelSession;
}): Promise<ToolTurnResult> {
  const response = await callModel(params.contents, {
    systemInstruction: params.systemInstruction,
    temperature: params.temperature ?? 0.3,
    tools: [{ functionDeclarations: params.functionDeclarations }],
    toolConfig: { functionCallingConfig: { mode: FunctionCallingConfigMode.AUTO } },
    // We execute tools ourselves so every call can be validated and gated.
    automaticFunctionCalling: { disable: true },
  }, params.deadline, params.session);
  assertNotBlocked(response);

  const content = response.candidates?.[0]?.content;
  if (!content?.parts?.length) {
    throw new AiServiceError('AI_BAD_RESPONSE', 502, 'The AI returned an empty response. Please try again.');
  }
  // Read text parts directly (response.text warns when function calls are present); skip thoughts.
  const text = content.parts
    .filter((part) => typeof part.text === 'string' && !part.thought)
    .map((part) => part.text)
    .join('')
    .trim();
  return {
    content: { role: 'model', parts: content.parts },
    functionCalls: response.functionCalls ?? [],
    text,
  };
}

/** Single-shot generation with a JSON schema, validated with Zod. */
export async function generateStructured<T>(params: {
  systemInstruction: string;
  prompt: string;
  jsonSchema: Record<string, unknown>;
  validator: ZodType<T>;
  temperature?: number;
  /** Epoch ms by which the call must finish. */
  deadline?: number;
}): Promise<T> {
  const response = await callModel([{ role: 'user', parts: [{ text: params.prompt }] }], {
    systemInstruction: params.systemInstruction,
    temperature: params.temperature ?? 0.2,
    responseMimeType: 'application/json',
    responseJsonSchema: params.jsonSchema,
  }, params.deadline);
  assertNotBlocked(response);

  let parsed: unknown;
  try {
    parsed = JSON.parse(response.text ?? '');
  } catch {
    throw new AiServiceError('AI_BAD_RESPONSE', 502, 'The AI returned malformed output. Please try again.');
  }
  const result = params.validator.safeParse(parsed);
  if (!result.success) {
    console.error('[gemini] structured output failed validation', result.error.issues.slice(0, 5));
    throw new AiServiceError('AI_BAD_RESPONSE', 502, 'The AI returned unexpected output. Please try again.');
  }
  return result.data;
}
