/**
 * Small text helpers for the chat turn. Import-free, so Jest can load it.
 */

/** Longest automatic title, in characters. */
export const TITLE_MAX_CHARS = 48;

/** Today's date as the business sees it, e.g. "Wednesday 4 November 2026". */
export function todayIn(timeZone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone,
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    })
      .format(now)
      .replace(',', '');
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** A thread title from its first question: the first words, on a word break. */
export function titleFrom(question: string): string {
  const flat = question.replace(/\s+/g, ' ').trim();
  if (flat.length <= TITLE_MAX_CHARS) return flat.replace(/[?.!]+$/, '');
  const cut = flat.slice(0, TITLE_MAX_CHARS);
  const space = cut.lastIndexOf(' ');
  return `${(space > 20 ? cut.slice(0, space) : cut).replace(/[,;:]+$/, '')}…`;
}
