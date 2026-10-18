/**
 * Each API error code's sentence in the UI language (i18n-plan §3.4), looked
 * up by `toPresentedError` outside English.
 *
 * The table (`error-messages.ts`, every `ERROR_CODES` entry outside `socket`)
 * is its own chunk: about 420 sentences in three languages would otherwise
 * ride along in every page, the guest store included. The app loads it at
 * start (`loadErrorMessages()` in the root layout and the server's `init`),
 * long before anyone can hit an error; until it arrives the server's English
 * or a status sentence shows, never a raw code.
 */
type Table = typeof import('./error-messages');

let table: Table | null = null;
let pending: Promise<void> | null = null;

/** Load the sentences (idempotent). Await it where an error may be shown at once (SSR, tests). */
export function loadErrorMessages(): Promise<void> {
  pending ??= import('./error-messages').then((mod) => {
    table = mod;
  });
  return pending;
}

/** `true` once the table is in (tests). */
export const errorMessagesLoaded = (): boolean => table !== null;

/**
 * The sentence for `code`: the first named form whose `when` matches and
 * whose params `details` all carries as non-empty strings or numbers
 * (`{ item: 'Paneer Tikka' }`), else the generic one; `null` for a code with
 * no sentence or before the table loads.
 */
export function codeMessage(code: string, details: unknown): string | null {
  if (!table) return null;
  const bag = details && typeof details === 'object' ? (details as Record<string, unknown>) : null;
  for (const named of bag ? (table.NAMED_ERROR_MESSAGES[code] ?? []) : []) {
    const params = namedParams(named, bag!);
    if (params) return (named.message as (p: Record<string, string>) => string)(params);
  }
  const generic = table.ERROR_MESSAGES[code as keyof typeof table.ERROR_MESSAGES];
  return generic ? generic() : null;
}

function namedParams(
  named: { readonly params: readonly string[]; readonly when?: Readonly<Record<string, string>> },
  details: Record<string, unknown>,
): Record<string, string> | null {
  for (const [field, value] of Object.entries(named.when ?? {})) {
    if (details[field] !== value) return null;
  }
  const params: Record<string, string> = {};
  for (const name of named.params) {
    const value = details[name];
    if (typeof value === 'number' && Number.isFinite(value)) params[name] = String(value);
    else if (typeof value === 'string' && value.trim() !== '') params[name] = value;
    else return null;
  }
  return params;
}
