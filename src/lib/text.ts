/**
 * Small text utilities shared by the AI assistant (isomorphic).
 */

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

/**
 * Google Calendar stores descriptions written in its web UI as light HTML.
 * Convert to plain text so the AI and the comparison view see clean content.
 */
export function htmlToPlainText(input: string): string {
  if (!input) return '';
  if (!/<[a-z][\s\S]*>/i.test(input)) return input.trim();
  return input
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6])>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => ENTITIES[m] ?? m)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Removes control characters (except newline/tab) and trims to `max` characters. */
export function sanitiseText(input: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

export function truncate(input: string, max: number): string {
  return input.length > max ? `${input.slice(0, max)}…` : input;
}
