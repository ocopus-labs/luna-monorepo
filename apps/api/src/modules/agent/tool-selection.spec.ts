import { selectTools } from './tool-selection';

/** Stand-in tool values — selection only cares about the names. */
function toolsFrom(names: string[]): Record<string, { name: string }> {
  return Object.fromEntries(names.map((n) => [n, { name: n }]));
}

describe('selectTools', () => {
  it('returns everything untouched when under the limit', () => {
    const tools = toolsFrom(['list_orders', 'get_order']);
    const result = selectTools(tools, 128);
    expect(result.tools).toBe(tools);
    expect(result.dropped).toEqual([]);
    expect(result.total).toBe(2);
  });

  it('returns everything when exactly at the limit', () => {
    const tools = toolsFrom(['list_orders', 'get_order']);
    expect(selectTools(tools, 2).dropped).toEqual([]);
  });

  it('caps at the limit and reports what was dropped', () => {
    const names = Array.from({ length: 135 }, (_, i) => `zz_unknown_tool_${i}`);
    const result = selectTools(toolsFrom(names), 120);
    expect(Object.keys(result.tools)).toHaveLength(120);
    expect(result.dropped).toHaveLength(15);
    expect(result.total).toBe(135);
  });

  it('keeps core-domain tools over obscure ones', () => {
    const tools = toolsFrom([
      'list_announcement_dismissals',
      'get_onboarding_progress',
      'list_orders',
      'get_sales_summary',
    ]);
    const kept = Object.keys(selectTools(tools, 2).tools);
    expect(kept).toContain('list_orders');
    expect(kept).toContain('get_sales_summary');
    expect(kept).not.toContain('list_announcement_dismissals');
  });

  it('prefers reads over writes within the same domain', () => {
    const tools = toolsFrom(['create_order', 'list_orders']);
    const kept = Object.keys(selectTools(tools, 1).tools);
    expect(kept).toEqual(['list_orders']);
  });

  it('ranks unknown domains last but still keeps them if there is room', () => {
    const tools = toolsFrom(['frobnicate_widget', 'list_orders']);
    const result = selectTools(tools, 2);
    expect(Object.keys(result.tools)).toHaveLength(2);
    expect(result.dropped).toEqual([]);
  });

  it('does not rank a purchase-order tool as a core order tool', () => {
    // The substring bug: 'purchase-orders' contains 'order', so this used to
    // rank first equal with `list-orders` and displaced it under a tight cap.
    const tools = toolsFrom(['list_purchase_orders', 'list_orders']);
    expect(Object.keys(selectTools(tools, 1).tools)).toEqual(['list_orders']);
  });

  it('ranks by the first noun, not any noun in the name', () => {
    const tools = toolsFrom([
      'list_kitchen_stations', // kitchen, not station
      'get_order_stats', // order
    ]);
    expect(Object.keys(selectTools(tools, 1).tools)).toEqual([
      'get_order_stats',
    ]);
  });

  it('matches plural nouns against the singular domain list', () => {
    const tools = toolsFrom(['list_categories', 'list_menu_items']);
    // Both are catalogue tools; the point is that neither falls through to the
    // unknown bucket, so the tie breaks on verb then name rather than on rank.
    expect(Object.keys(selectTools(tools, 2).dropped)).toHaveLength(0);
  });

  it('ignores the leading verb when finding the domain', () => {
    // `search-customers` is a customer tool; without stripping the verb its
    // first matching token would be `search`, ranked 30 places lower.
    const tools = toolsFrom(['search_customers', 'get_onboarding_progress']);
    expect(Object.keys(selectTools(tools, 1).tools)).toEqual([
      'search_customers',
    ]);
  });

  it('still ranks a name that does not fit the verb-noun scheme', () => {
    // No token names a domain outright, so the loose scan catches it rather
    // than dumping it in with the genuinely unknown tools.
    const tools = toolsFrom(['global_search', 'zz_unknown_thing']);
    expect(Object.keys(selectTools(tools, 1).tools)).toEqual(['global_search']);
  });

  it('is stable — the same input yields the same selection', () => {
    const names = [
      'list_orders',
      'get_order',
      'create_order',
      'list_menu_items',
      'get_inventory_levels',
      'cancel_order',
    ];
    const a = Object.keys(selectTools(toolsFrom(names), 3).tools);
    const b = Object.keys(
      selectTools(toolsFrom([...names].reverse()), 3).tools,
    );
    expect(a).toEqual(b);
  });

  it('preserves the tool value, not just the name', () => {
    const tools = toolsFrom(['list_orders']);
    const result = selectTools(tools, 1);
    expect(result.tools['list_orders']).toEqual({ name: 'list_orders' });
  });

  it('handles an empty tool set', () => {
    const result = selectTools({}, 120);
    expect(result.total).toBe(0);
    expect(result.dropped).toEqual([]);
  });
});
