/**
 * Sentences with something rich inside them (a link, a bold email) stay one
 * message, so translators can move the slot where their grammar needs it:
 *
 *   m.auth_register_terms({ terms: slot('terms'), privacy: slot('privacy') })
 *
 * renders through `<RichText>`, which swaps each slot for a snippet. Never
 * build a sentence by joining translated fragments.
 */
const MARK = '\u0001';

/** The placeholder value for a named slot. */
export function slot(name: string): string {
  return `${MARK}${name}${MARK}`;
}

export type RichPart = { readonly text: string } | { readonly slot: string };

/** A rendered message → text and slot parts, in order. */
export function richParts(text: string): RichPart[] {
  return text
    .split(MARK)
    .map((piece, i): RichPart => (i % 2 === 1 ? { slot: piece } : { text: piece }))
    .filter((part) => 'slot' in part || part.text !== '');
}
