/**
 * The question a hand-off sends (AI-FR-42): the person's words, trimmed,
 * with what the page was showing when they asked, so "why did this drop"
 * reaches the assistant with its "this". Empty text sends nothing.
 */
export const HANDOFF_MAX = 2000;

export function handoffQuestion(text: string, about?: string): string | null {
  const question = text.trim().slice(0, HANDOFF_MAX);
  if (!question) return null;
  const context = about?.trim();
  return context ? `${question}\n\n(Asked from ${context})` : question;
}
