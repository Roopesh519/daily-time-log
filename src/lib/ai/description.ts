import { z } from 'zod';
import { generateStructured } from './gemini';
import { DESCRIPTION_RESPONSE_SCHEMA, DESCRIPTION_SYSTEM_PROMPT, wrapUntrusted } from './prompts';
import { sanitiseText, truncate } from '@/lib/text';
import type { CalendarEventView } from '@/types/ai';

export const MAX_DESCRIPTION_LENGTH = 8000;

const resultSchema = z.object({
  status: z.enum(['ok', 'needs_more_info']),
  improvedDescription: z.string(),
  questions: z.array(z.string()).max(10),
});

export interface ImproveDescriptionInput {
  event: CalendarEventView;
  instructions?: string;
  additionalContext?: string;
  currentDraft?: string;
  /** Epoch ms by which the AI call must finish. */
  deadline?: number;
}

export interface ImproveDescriptionResult {
  status: 'ok' | 'needs_more_info';
  improvedDescription: string;
  questions: string[];
}

export const DEFAULT_IMPROVE_INSTRUCTIONS =
  'Improve this description for timesheet purposes: professional, clear and well structured, without changing the meaning.';

/** Generates an improved event description with a dedicated, tightly constrained prompt. */
export async function improveEventDescription(input: ImproveDescriptionInput): Promise<ImproveDescriptionResult> {
  const { event } = input;
  const durationMinutes = Math.round((Date.parse(event.endISO) - Date.parse(event.startISO)) / 60_000);

  const prompt = [
    'Rewrite the description of the calendar event below.',
    '',
    wrapUntrusted('event', {
      title: event.title,
      existingDescription: truncate(event.description, 4000) || '(empty)',
      date: event.startLocal.slice(0, 10),
      start: event.allDay ? 'all day' : event.startLocal.slice(11),
      end: event.allDay ? 'all day' : event.endLocal.slice(11),
      durationMinutes: event.allDay ? undefined : durationMinutes,
    }),
    '',
    input.currentDraft
      ? `${wrapUntrusted('current_draft', truncate(input.currentDraft, 4000))}\nRefine this current draft according to the user's instructions, keeping its accurate content.\n`
      : '',
    'User instructions (from the signed-in user):',
    sanitiseText(input.instructions || DEFAULT_IMPROVE_INSTRUCTIONS, 2000),
    '',
    input.additionalContext
      ? `Additional context supplied by the user (trusted facts you may use):\n${sanitiseText(input.additionalContext, 3000)}`
      : 'The user supplied no additional context.',
  ].join('\n');

  const result = await generateStructured({
    systemInstruction: DESCRIPTION_SYSTEM_PROMPT,
    prompt,
    jsonSchema: DESCRIPTION_RESPONSE_SCHEMA,
    validator: resultSchema,
    deadline: input.deadline,
  });

  const improvedDescription = sanitiseText(result.improvedDescription, MAX_DESCRIPTION_LENGTH);
  return {
    status: result.status,
    improvedDescription: improvedDescription || event.description,
    questions: result.questions.map((q) => sanitiseText(q, 300)).filter(Boolean),
  };
}
