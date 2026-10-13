import { isDestructiveTool, buildSystemPrompt } from './system-prompt';
import { DESTRUCTIVE_TOOL_CASES } from 'src/modules/mcp/destructive-tools';

/**
 * The assistant's approval gate must agree with the MCP server's own
 * `destructive` scope. An audit found 9 of these 17 were ungated — the
 * assistant matched hyphenated tool names against underscore patterns, so
 * `send-sms`, `send-campaign`, `redeem-loyalty-points` and others ran with no
 * confirmation. This suite pins every one.
 */
describe('destructive gate agrees with the MCP server', () => {
  it.each(DESTRUCTIVE_TOOL_CASES.map((c) => c.tool))(
    'requires approval for %s',
    (tool) => {
      expect(isDestructiveTool(tool)).toBe(true);
    },
  );

  it('covers every tool the server gates behind the destructive scope', () => {
    const ungated = DESTRUCTIVE_TOOL_CASES.map((c) => c.tool).filter(
      (t) => !isDestructiveTool(t),
    );
    expect(ungated).toEqual([]);
  });
});

describe('isDestructiveTool', () => {
  it.each([
    'cancel_order',
    'refund_payment',
    'delete_menu_item',
    'void_invoice',
    'remove_staff_member',
    'adjust_stock_level',
    'close_drawer',
    'deactivate_coupon',
    'archive_customer',
    'write_off_inventory',
    'transfer_stock',
    'payout_vendor',
  ])('flags %s as destructive', (name) => {
    expect(isDestructiveTool(name)).toBe(true);
  });

  it.each([
    'list_orders',
    'get_order',
    'search_menu_items',
    'get_sales_summary',
    'list_customers',
  ])('does not flag %s', (name) => {
    expect(isDestructiveTool(name)).toBe(false);
  });

  it.each([
    // Previously passed unchecked. `create-payment` and `update-item-price`
    // are the reason the polarity was inverted: both move money, and neither
    // matched any pattern on the old list.
    'create-payment',
    'create-order',
    'update-item-price',
    'update-order-status',
    'update-tax-settings',
    'update-customer',
    'send-push',
    'invite-franchise-staff',
    'sync-franchise-settings-to-locations',
    'award-loyalty-points-for-order',
    'receive-purchase-order-items',
    'bulk-create-shifts',
  ])('now requires approval for %s', (name) => {
    expect(isDestructiveTool(name)).toBe(true);
  });

  it('matches case-insensitively', () => {
    expect(isDestructiveTool('CANCEL_ORDER')).toBe(true);
    expect(isDestructiveTool('Refund_Payment')).toBe(true);
  });

  it('flags cash-drawer closing under its real tool name', () => {
    // Regression: the pattern was `close_drawer`, which does not appear in
    // `close_cash_drawer`, so the call ran without approval.
    expect(isDestructiveTool('close_cash_drawer')).toBe(true);
  });

  it('never flags a read, even on a destructive-sounding noun', () => {
    expect(isDestructiveTool('list_drawer_sessions')).toBe(false);
    expect(isDestructiveTool('get_refund_status')).toBe(false);
    expect(isDestructiveTool('search_cancelled_orders')).toBe(false);
    expect(isDestructiveTool('view_transfer_history')).toBe(false);
  });

  it('treats hyphenated and underscored names identically', () => {
    // The real MCP surface is hyphenated; the patterns were underscore-only,
    // so these matched nothing before the audit.
    expect(isDestructiveTool('close-cash-drawer')).toBe(true);
    expect(isDestructiveTool('adjust-stock-level')).toBe(true);
    expect(isDestructiveTool('write-off-inventory')).toBe(true);
  });

  it('does not prompt on cash-drawer reads', () => {
    // These were false positives: `get_` never matched `get-`.
    expect(isDestructiveTool('get-cash-drawer-history')).toBe(false);
    expect(isDestructiveTool('get-cash-drawer-session')).toBe(false);
    expect(isDestructiveTool('get-current-cash-drawer-session')).toBe(false);
  });

  it('defaults an unclassified mutation to requiring approval', () => {
    expect(isDestructiveTool('purge-old-orders')).toBe(true);
    expect(isDestructiveTool('revoke-access')).toBe(true);
  });

  it('defaults a tool nobody anticipated to requiring approval', () => {
    // The point of the inversion: a tool added tomorrow under a name matching
    // no known verb is gated without anyone having to remember to classify it.
    expect(isDestructiveTool('frobnicate-widget')).toBe(true);
    expect(isDestructiveTool('reconcile-ledger')).toBe(true);
  });

  it('passes the read verbs that front real read-only tool families', () => {
    expect(isDestructiveTool('check-plan-feature-access')).toBe(false);
    expect(isDestructiveTool('estimate-wait-time')).toBe(false);
    expect(isDestructiveTool('preview-customer-segment')).toBe(false);
    expect(isDestructiveTool('detect-shift-conflicts')).toBe(false);
    expect(isDestructiveTool('validate-coupon')).toBe(false);
    expect(isDestructiveTool('calculate-delivery-fee')).toBe(false);
    expect(isDestructiveTool('export-tax-report')).toBe(false);
  });

  it('passes reads whose names do not fit the prefix scheme', () => {
    expect(isDestructiveTool('global-search')).toBe(false);
  });

  it('passes the allowlisted high-frequency front-of-house mutations', () => {
    // Confirmation on every one of these would train operators to click
    // through approvals without reading them.
    expect(isDestructiveTool('add-to-waitlist')).toBe(false);
    expect(isDestructiveTool('seat-reservation')).toBe(false);
    expect(isDestructiveTool('toggle-item-availability')).toBe(false);
  });

  it('does not exempt the export tool that persists a record', () => {
    // `export-` is a read prefix, but this one writes an export row, so it is
    // deliberately named `create-` and must still pause.
    expect(isDestructiveTool('create-accounting-export')).toBe(true);
  });

  it('lets the router search run unattended but gates an unresolved invoke', () => {
    // `resolveEffectiveToolName` unwraps `invoke_tool` to its real target; when
    // the target cannot be resolved it falls back to the router's own name,
    // which must therefore fail closed.
    expect(isDestructiveTool('search_tools')).toBe(false);
    expect(isDestructiveTool('invoke_tool')).toBe(true);
  });
});

describe('buildSystemPrompt', () => {
  const ctx = {
    businessName: 'Test Cafe',
    businessType: 'cafe',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    userName: 'Rohit',
    userRole: 'business_owner',
    apiKeyName: 'My Key',
  };

  it('pins the business currency and timezone into the prompt', () => {
    const prompt = buildSystemPrompt(ctx);
    expect(prompt).toContain('INR');
    expect(prompt).toContain('Asia/Kolkata');
  });

  it('forbids currency conversion, which has no rate source', () => {
    expect(buildSystemPrompt(ctx)).toContain(
      'Never convert between currencies',
    );
  });

  it('introduces itself as JAY', () => {
    expect(buildSystemPrompt(ctx)).toContain('You are JAY');
  });

  it('names the business and the acting user', () => {
    const prompt = buildSystemPrompt(ctx);
    expect(prompt).toContain('Test Cafe');
    expect(prompt).toContain('Rohit');
    expect(prompt).toContain('business_owner');
  });

  // The register is a product surface, not a nicety: operators were getting
  // answers written for a developer — code fences, raw tool output, "I called
  // the X tool with…". These pin the instructions that hold that back.
  it('rules out developer-shaped output', () => {
    const prompt = buildSystemPrompt(ctx);
    expect(prompt).toContain('not a coding assistant');
    expect(prompt).toContain('Never show code or raw data');
    expect(prompt).toContain('Never narrate the machinery');
  });

  it('names the product as Luna, never an old working name', () => {
    // The platform is being generalised past restaurants; a salon's assistant
    // introducing itself as part of "RestaurantPro" reads as the wrong product.
    const prompt = buildSystemPrompt({ ...ctx, businessType: 'salon' });
    expect(prompt).toContain('built into Luna,');
    expect(prompt).not.toContain('RestaurantPro');
    expect(prompt).not.toMatch(/ocopus/i);
  });
});
