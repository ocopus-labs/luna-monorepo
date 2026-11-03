import { m } from '@ocopus/i18n/messages';
import type { ActionItem, LiveListItem } from '@ocopus/ui';

/**
 * The home's "Now" lines (`nowRows`) as the Overview's "Needs you"
 * ActionList (archetypes §1): one sentence per line ("Cash drawer: Open
 * since 10:02"), the detail under it, lines that need someone first and
 * marked, each a link with its verb when the caller can open the page.
 * A line that failed on the server is said ("Couldn't load: Low stock");
 * the page offers one Retry under the list. Call in a `$derived` (words
 * follow the language).
 */
const needsSomeone = (r: LiveListItem) =>
  r.status?.tone === 'warning' || r.status?.tone === 'destructive';

/** The verb under an attention line ("Review", "Reorder"); calm lines have none. */
function verbOf(r: LiveListItem, attention: boolean): string | null {
  const word = attention ? r.status?.word : undefined;
  if (!word || !r.href) return null;
  return word === m.dash_now_needs_you() ? m.dash_need_review() : word;
}

function detailOf(r: LiveListItem, attention: boolean): string | null {
  const late = r.id === 'kitchen' && attention;
  if (late && r.hint) return m.dash_need_late({ detail: r.hint });
  return r.hint ?? null;
}

function itemOf(r: LiveListItem): ActionItem {
  if (r.value === null) {
    return { id: r.id, icon: r.icon, title: m.dash_need_failed({ label: r.label }), tone: 'calm' };
  }
  const attention = needsSomeone(r);
  return {
    id: r.id,
    icon: r.icon,
    title: m.dash_need_label_value({ label: r.label, value: r.value }),
    detail: detailOf(r, attention),
    tone: attention ? 'attention' : 'calm',
    href: r.href ?? null,
    action: verbOf(r, attention),
  };
}

export function needsFrom(rows: readonly LiveListItem[]): ActionItem[] {
  const items = rows.map(itemOf);
  // Attention first; otherwise the server's order.
  return [
    ...items.filter((i) => i.tone === 'attention'),
    ...items.filter((i) => i.tone !== 'attention'),
  ];
}
