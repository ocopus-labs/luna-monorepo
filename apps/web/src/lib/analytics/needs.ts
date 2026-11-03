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
export function needsFrom(rows: readonly LiveListItem[]): ActionItem[] {
  const items = rows.map<ActionItem>((r) => {
    const attention = r.status?.tone === 'warning' || r.status?.tone === 'destructive';
    if (r.value === null) {
      return { id: r.id, icon: r.icon, title: m.dash_need_failed({ label: r.label }), tone: 'calm' };
    }
    const late = r.id === 'kitchen' && attention;
    return {
      id: r.id,
      icon: r.icon,
      title: m.dash_need_label_value({ label: r.label, value: r.value }),
      detail: late && r.hint ? m.dash_need_late({ detail: r.hint }) : (r.hint ?? null),
      tone: attention ? 'attention' : 'calm',
      href: r.href ?? null,
      // The verb only where something needs doing; calm lines are a link with a chevron.
      action:
        r.href && attention && r.status
          ? r.status.word === m.dash_now_needs_you()
            ? m.dash_need_review()
            : r.status.word
          : null,
    };
  });
  // Attention first; otherwise the server's order.
  return [...items.filter((i) => i.tone === 'attention'), ...items.filter((i) => i.tone !== 'attention')];
}
