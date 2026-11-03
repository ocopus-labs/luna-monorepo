import { describe, expect, it } from 'vitest';
import { needsFrom } from './needs';

describe('needsFrom (dashboard "Needs you")', () => {
  it('puts lines that need someone first, as sentences with their verb', () => {
    const items = needsFrom([
      { id: 'openOrders', icon: 'open-orders', label: 'Open orders', value: '3', href: '/o' },
      {
        id: 'lowStock',
        icon: 'inventory',
        label: 'Low stock',
        value: '2 out · 5 low',
        hint: 'Shirt 0 pcs',
        status: { word: 'Reorder', tone: 'warning' },
        href: '/inv',
      },
      { id: 'onDuty', icon: 'team', label: 'On duty', value: '2', href: null },
    ]);
    expect(items.map((i) => i.id)).toEqual(['lowStock', 'openOrders', 'onDuty']);
    expect(items[0]!).toMatchObject({
      title: 'Low stock: 2 out · 5 low',
      detail: 'Shirt 0 pcs',
      tone: 'attention',
      action: 'Reorder',
    });
    expect(items[1]!).toMatchObject({ title: 'Open orders: 3', action: null, tone: 'calm', href: '/o' });
    // No page to open: no verb.
    expect(items[2]!.action).toBeNull();
  });

  it('says a failed line instead of a figure', () => {
    const [item] = needsFrom([
      { id: 'drawer', icon: 'cash', label: 'Cash drawer', value: null, onRetry: () => {} },
    ]);
    expect(item!.title).toBe('Couldn’t load: Cash drawer');
    expect(item!.href).toBeUndefined();
  });

  it('marks a late kitchen in words, not colour alone', () => {
    const [item] = needsFrom([
      {
        id: 'kitchen',
        icon: 'kitchen',
        label: 'In the kitchen',
        value: '4 tickets',
        hint: 'Oldest 31 min',
        status: { word: 'Running late', tone: 'warning' },
        href: '/kds',
      },
    ]);
    expect(item!.detail).toBe('Running late · Oldest 31 min');
  });
});
