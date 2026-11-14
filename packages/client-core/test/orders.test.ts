import { describe, expect, it, vi } from 'vitest';
import {
  RefundAttemptLockedError,
  ackRefusal,
  allDayCounts,
  createRefundAttemptStore,
  createSocketManager,
  listQuery,
  maskName,
  nextDateKey,
  openSelfReport,
  ordersKeys,
  parseOrder,
  parseOrderCounts,
  parseOrderPayments,
  parseRefunds,
  refundBody,
  refundState,
  type SocketLike,
} from '../src';

// ── A fake socket.io client ─────────────────────────────────────────────

class FakeSocket implements SocketLike {
  connected = false;
  readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  readonly emitted: { event: string; args: unknown[] }[] = [];
  ackWith: (event: string, arg: unknown) => unknown = (event) => ({
    event: event === 'join:display' ? 'joined:display' : 'joined',
  });
  connectCalls = 0;
  disconnectCalls = 0;

  on(event: string, fn: (...args: unknown[]) => void) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(fn);
  }
  off(event: string, fn: (...args: unknown[]) => void) {
    this.listeners.get(event)?.delete(fn);
  }
  emit(event: string, ...args: unknown[]) {
    this.emitted.push({ event, args });
    const ack = args[1];
    const answer = this.ackWith(event, args[0]);
    // A NestJS handler that returns `{ event, data }` emits instead of acking.
    if (typeof ack === 'function' && answer !== undefined) ack(answer);
  }
  connect() {
    this.connectCalls += 1;
  }
  disconnect() {
    this.disconnectCalls += 1;
    this.connected = false;
  }
  /** Simulate the server side. */
  fire(event: string, ...args: unknown[]) {
    for (const fn of [...(this.listeners.get(event) ?? [])]) fn(...args);
  }
  open() {
    this.connected = true;
    this.fire('connect');
  }
  drop() {
    this.connected = false;
    this.fire('disconnect');
  }
  count(): number {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }
}

function setup(idleMs = 30_000) {
  const socket = new FakeSocket();
  const timers: { fn: () => void; ms: number; cleared: boolean }[] = [];
  const manager = createSocketManager({
    create: () => socket,
    idleMs,
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => {
      (t as { cleared: boolean }).cleared = true;
    },
  });
  const runTimers = () => {
    for (const t of timers.splice(0)) if (!t.cleared) t.fn();
  };
  return { socket, manager, runTimers };
}

const biz = { kind: 'business', id: 'b1' } as const;

describe('socket manager: maintenance refusals (public board, D16)', () => {
  const display = { kind: 'display', slug: 'chai' } as const;

  it('surfaces a MAINTENANCE handshake refusal and clears it on connect', () => {
    const { socket, manager } = setup();
    const sub = manager.acquire(display, { 'display:changed': () => {} });
    socket.fire('connect_error', new Error('MAINTENANCE'));
    expect(sub.state).toMatchObject({ live: false, connectError: 'MAINTENANCE' });
    socket.fire('connect_error', new Error('xhr poll error'));
    expect(sub.state.connectError).toBeNull();
    socket.fire('connect_error', new Error('MAINTENANCE'));
    socket.open();
    expect(sub.state).toMatchObject({ connectError: null });
  });

  it('a public screen joins with its audience; the staff board with the slug', () => {
    const { socket, manager } = setup();
    manager.acquire({ kind: 'display', slug: 'chai', audience: 'public' }, {});
    manager.acquire({ kind: 'display', slug: 'cafe' }, {});
    socket.open();
    const joins = socket.emitted.filter((e) => e.event === 'join:display').map((e) => e.args[0]);
    expect(joins).toEqual([{ slug: 'chai', audience: 'public' }, 'cafe']);
  });

  it('reconnect() connects again only while disconnected', () => {
    const { socket, manager } = setup();
    manager.acquire(display, { 'display:changed': () => {} });
    expect(socket.connectCalls).toBe(1);
    manager.reconnect();
    expect(socket.connectCalls).toBe(2);
    socket.open();
    manager.reconnect();
    expect(socket.connectCalls).toBe(2);
  });
});

describe('socket manager: ref-counted rooms (FND-FR-57)', () => {
  it('opens lazily and joins once per room, whatever the number of holders', () => {
    const { socket, manager } = setup();
    const a = manager.acquire(biz, { 'order:created': () => {} });
    const b = manager.acquire(biz, { 'order:updated': () => {} });
    expect(socket.connectCalls).toBe(1);
    socket.open();
    expect(socket.emitted.filter((e) => e.event === 'join:business')).toHaveLength(1);
    expect(manager.rooms().get('business:b1')).toBe(2);
    expect(a.state.live).toBe(true);
    b.release();
    expect(manager.rooms().get('business:b1')).toBe(1);
    expect(socket.emitted.some((e) => e.event === 'leave:business')).toBe(false);
  });

  it('leaving the KDS three times leaves one handler set and the shell listener alive (ORD-FR-59)', () => {
    const { socket, manager } = setup();
    const shellPlan = vi.fn();
    const shell = manager.acquire(biz, { 'subscription:plan_changed': shellPlan });
    socket.open();
    const baseline = socket.count();
    for (let i = 0; i < 3; i++) {
      const kds = manager.acquire(biz, { 'order:created': () => {}, 'item:status': () => {} });
      kds.release();
      kds.release(); // idempotent
    }
    expect(socket.count()).toBe(baseline);
    expect(socket.disconnectCalls).toBe(0);
    socket.fire('subscription:plan_changed', { plan: 'pro' });
    expect(shellPlan).toHaveBeenCalledTimes(1);
    expect(shell.state.live).toBe(true);
  });

  it('dispatches each event once per holder, and not after release', () => {
    const { socket, manager } = setup();
    const one = vi.fn();
    const two = vi.fn();
    const a = manager.acquire(biz, { 'order:created': one });
    manager.acquire(biz, { 'order:created': two });
    socket.open();
    socket.fire('order:created', { id: 'o1' });
    expect(one).toHaveBeenCalledTimes(1);
    expect(two).toHaveBeenCalledTimes(1);
    a.release();
    socket.fire('order:created', { id: 'o2' });
    expect(one).toHaveBeenCalledTimes(1);
    expect(two).toHaveBeenCalledTimes(2);
  });

  it('leaves the room on the last release and disconnects only after the idle window', () => {
    const { socket, manager, runTimers } = setup();
    const a = manager.acquire(biz, { 'order:created': () => {} });
    socket.open();
    a.release();
    expect(socket.emitted.at(-1)?.event).toBe('leave:business');
    expect(socket.disconnectCalls).toBe(0);
    runTimers();
    expect(socket.disconnectCalls).toBe(1);
    expect(socket.count()).toBe(0);
  });

  it('re-acquiring inside the idle window keeps the socket', () => {
    const { socket, manager, runTimers } = setup();
    manager.acquire(biz, {}).release();
    socket.open();
    manager.acquire(biz, {});
    runTimers();
    expect(socket.disconnectCalls).toBe(0);
  });

  it('rejoins every held room after a reconnect and reports reconnecting meanwhile', () => {
    const { socket, manager } = setup();
    const sub = manager.acquire(biz, {});
    const states: string[] = [];
    sub.watch((s) => states.push(`${s.connection}:${s.live}`));
    socket.open();
    socket.drop();
    expect(sub.state).toMatchObject({ live: false, connection: 'reconnecting' });
    socket.open();
    expect(socket.emitted.filter((e) => e.event === 'join:business')).toHaveLength(2);
    expect(sub.state.live).toBe(true);
    expect(states).toContain('reconnecting:false');
  });

  it('maps a refused join to a refusal and delivers no events to it', () => {
    const { socket, manager } = setup();
    socket.ackWith = () => ({ event: 'error', data: { code: 'BUSINESS_SUSPENDED', message: 'x' } });
    const handler = vi.fn();
    const sub = manager.acquire(biz, { 'order:created': handler });
    socket.open();
    expect(sub.state).toMatchObject({
      live: false,
      connection: 'refused',
      refusal: 'BUSINESS_SUSPENDED',
    });
    socket.fire('order:created', {});
    expect(handler).not.toHaveBeenCalled();
  });

  it('dispose drops everything', () => {
    const { socket, manager } = setup();
    manager.acquire(biz, { 'order:created': () => {} });
    socket.open();
    manager.dispose();
    expect(socket.disconnectCalls).toBe(1);
    expect(socket.count()).toBe(0);
    expect(manager.rooms().size).toBe(0);
  });

  it('accepts a join answered by an event instead of the ack (NestJS WsResponse)', () => {
    const { socket, manager } = setup();
    socket.ackWith = () => undefined;
    const sub = manager.acquire(biz, { 'order:created': () => {} });
    const emit = socket.emit.bind(socket);
    socket.emit = (event: string, ...args: unknown[]) => {
      emit(event);
      if (event === 'join:business') socket.fire('joined', { businessId: args[0] });
    };
    socket.open();
    expect(sub.state.live).toBe(true);
    const refused = setup();
    refused.socket.ackWith = () => undefined;
    const r = refused.manager.acquire(biz, {});
    refused.socket.open();
    refused.socket.fire('error', { code: 'FORBIDDEN', message: 'no' });
    expect(r.state).toMatchObject({ live: false, refusal: 'FORBIDDEN' });
  });

  it('reads refusal codes from either ack shape', () => {
    expect(ackRefusal({ event: 'joined', data: {} })).toBeNull();
    expect(ackRefusal({ event: 'error', data: { code: 'FORBIDDEN' } })).toBe('FORBIDDEN');
    expect(ackRefusal({ code: 'NOT_FOUND' })).toBe('NOT_FOUND');
    expect(ackRefusal(undefined)).toBeNull();
  });
});

describe('refund attempts (ORD-FR-36)', () => {
  let n = 0;
  const store = () => createRefundAttemptStore(() => `key-${++n}`);
  const input = { paymentId: 'p1', amountMinor: 7000n, method: 'cash', reason: 'Wrong item' };

  it('reuses the key for a retry of the same refund', () => {
    const s = store();
    const a = s.begin(input);
    s.markUnknown('p1');
    const b = s.begin(input);
    expect(b.key).toBe(a.key);
    expect(b.unknown).toBe(true);
  });

  it('refuses a different refund while an attempt is unresolved', () => {
    const s = store();
    s.begin(input);
    s.markUnknown('p1');
    expect(() => s.begin({ ...input, amountMinor: 1000n })).toThrow(RefundAttemptLockedError);
  });

  it('mints a new key only after a definitive response', () => {
    const s = store();
    const a = s.begin(input);
    s.settle('p1');
    const b = s.begin(input);
    expect(b.key).not.toBe(a.key);
    expect(s.get('p2')).toBeNull();
  });

  it('a changed body before any request gets a fresh key', () => {
    const s = store();
    const a = s.begin(input);
    const b = s.begin({ ...input, reason: 'Overcharged' });
    expect(b.key).not.toBe(a.key);
  });

  it('builds the body with the chosen method, reason and key (ORD-FR-32)', () => {
    expect(
      refundBody({
        paymentId: 'p1',
        amountMinor: 7000n,
        currency: 'INR',
        method: 'cash',
        gateway: 'razorpay',
        reason: ' Wrong item ',
        idempotencyKey: 'k1',
      }),
    ).toEqual({ amount: 70, refundMethod: 'cash', reason: 'Wrong item', idempotencyKey: 'k1' });
    expect(
      refundBody({
        paymentId: 'p1',
        amountMinor: 100n,
        currency: 'INR',
        method: 'original',
        gateway: 'stripe',
        reason: '',
        idempotencyKey: 'k2',
      }),
    ).toEqual({ amount: 1, refundMethod: 'stripe', idempotencyKey: 'k2' });
  });
});

describe('order parsing', () => {
  const raw = {
    order: {
      id: 'o1',
      orderNumber: 'ORD-MUX6YM3N-C2D4',
      status: 'preparing',
      paymentStatus: 'pending',
      orderType: 'dine_in',
      orderSource: 'customer_qr',
      priority: 'urgent',
      tableNumber: 'T4',
      currency: 'INR',
      balanceDue: '491.4',
      customerInfo: { name: 'Priya Sharma' },
      pricing: {
        subtotal: 520,
        discountAmount: 52,
        taxAmount: 23.4,
        total: 491.4,
        taxBreakdown: { componentTotals: { CGST: 11.7, SGST: 11.7 } },
      },
      items: [
        {
          id: 'i1',
          name: 'Masala dosa',
          quantity: 2,
          totalPrice: 390,
          status: 'ready',
          modifiers: { size: { name: 'Large' }, specialInstructions: 'No onion' },
        },
        {
          id: 'i2',
          name: 'Filter coffee',
          quantity: 1,
          totalPrice: 50,
          status: 'cancelled',
          cancellationReason: 'out_of_stock',
        },
      ],
      auditTrail: [
        { action: 'created', performedBy: 'u1', performedAt: '2026-10-07T07:10:00Z' },
        {
          action: 'status_changed',
          performedBy: 'u1',
          performedByName: 'Ravi',
          performedAt: '2026-10-07T07:20:00Z',
        },
      ],
      estimatedCompletionTime: '2026-10-07T07:35:00Z',
      createdAt: '2026-10-07T07:10:00Z',
    },
  };

  it('reads money as minor units and lines with their picks', () => {
    const o = parseOrder(raw);
    expect(o.balanceDueMinor).toBe(49140n);
    expect(o.pricing.taxLines.map((t) => t.label)).toEqual(['CGST', 'SGST']);
    expect(o.lines[0]).toMatchObject({
      id: 'i1',
      options: ['Large'],
      notes: 'No onion',
      totalMinor: 39000n,
    });
    expect(o.lines[1]!.cancellationReason).toBe('out_of_stock');
    expect(o.targetAt).toBe('2026-10-07T07:35:00Z');
  });

  it('reads QR risk flags, strings only; [] when absent', () => {
    expect(parseOrder({ id: 'o-1', riskFlags: ['tableNotSeated', 7, 'newDevice'] }).riskFlags).toEqual([
      'tableNotSeated',
      'newDevice',
    ]);
    expect(parseOrder({ id: 'o-2' }).riskFlags).toEqual([]);
  });

  it('never exposes the raw actor id; newest audit first', () => {
    const o = parseOrder(raw);
    expect(o.audit[0]).toMatchObject({ action: 'status_changed', actorName: 'Ravi' });
    expect(o.audit[1]!.actorName).toBeNull();
  });

  it('masks names for read-only roles', () => {
    expect(maskName('Priya Sharma')).toBe('P•••• S.');
    expect(maskName(null)).toBeNull();
  });

  it('counts all-day quantities from queued and cooking lines only', () => {
    const o = parseOrder(raw);
    const o2 = parseOrder({
      ...raw.order,
      id: 'o2',
      items: [
        {
          id: 'x',
          name: 'Masala dosa',
          quantity: 3,
          status: 'pending',
          modifiers: { size: { name: 'Large' } },
        },
      ],
    });
    const counts = allDayCounts([o, o2]);
    expect(counts.queued).toEqual([['Masala dosa · Large', 3]]);
    expect(counts.cooking).toEqual([]);
  });
});

describe('payments, refunds and self-reports', () => {
  const pays = parseOrderPayments(
    {
      payments: [
        {
          id: 'p1',
          amount: '100',
          method: 'upi',
          status: 'partially_refunded',
          createdAt: '2026-10-07T07:00:00Z',
        },
        {
          id: 'p2',
          amount: '50',
          method: 'upi',
          status: 'pending',
          idempotencyKey: 'self-report:o1',
          createdAt: '2026-10-07T07:05:00Z',
          updatedAt: '2026-10-07T07:06:00Z',
        },
      ],
      totalPaid: '100',
    },
    'INR',
  );

  it('finds the open self-report', () => {
    expect(openSelfReport(pays.payments, 'o1')?.id).toBe('p2');
    expect(openSelfReport(pays.payments, 'o2')).toBeNull();
  });

  it('remaining = amount − completed − pending refunds (ORD-FR-31)', () => {
    const p1 = pays.payments[0]!;
    const done = parseRefunds(
      {
        refunds: [{ id: 'r1', amount: '30', method: 'cash', status: 'completed', createdAt: 'x' }],
      },
      'INR',
    );
    expect(refundState(p1, done)).toMatchObject({
      remainingMinor: 7000n,
      refundable: true,
      pending: false,
    });
    const pending = parseRefunds(
      {
        refunds: [
          ...done.map((r) => ({ id: r.id, amount: '30', method: 'cash', status: 'completed' })),
          { id: 'r2', amount: '20', method: 'razorpay', status: 'pending' },
        ],
      },
      'INR',
    );
    expect(refundState(p1, pending)).toMatchObject({
      remainingMinor: 5000n,
      refundable: false,
      pending: true,
    });
    const failed = parseRefunds(
      { refunds: [{ id: 'r3', amount: '100', method: 'razorpay', status: 'failed' }] },
      'INR',
    );
    expect(refundState(p1, failed)).toMatchObject({ remainingMinor: 10000n, refundable: true });
  });

  it('a fully refunded or unsettled payment offers no refund', () => {
    const full = parseRefunds(
      { refunds: [{ id: 'r', amount: '100', method: 'cash', status: 'completed' }] },
      'INR',
    );
    expect(refundState(pays.payments[0]!, full).refundable).toBe(false);
    expect(refundState(pays.payments[1]!, []).refundable).toBe(false);
  });
});

describe('list query', () => {
  it('sends only set filters, with an exclusive next-day end (ORD-FR-09)', () => {
    expect(
      listQuery(
        { status: 'cancelled', from: '2026-10-01', to: '2026-10-01', limit: 50, offset: 0 },
        'Asia/Kolkata',
      ),
    ).toEqual({
      status: 'cancelled',
      fromDate: '2026-09-30T18:30:00.000Z',
      toDate: '2026-10-01T18:29:59.999Z',
      limit: 50,
      offset: 0,
    });
    // Completed range: completedTo is exclusive (BE-ORD-02).
    expect(
      listQuery(
        { by: 'completed', from: '2026-10-07', to: '2026-10-07', limit: 50, offset: 0 },
        'Asia/Kolkata',
      ),
    ).toEqual({
      completedFrom: '2026-10-06T18:30:00.000Z',
      completedTo: '2026-10-07T18:30:00.000Z',
      limit: 50,
      offset: 0,
    });
    expect(nextDateKey('2026-12-31')).toBe('2027-01-01');
  });
});

describe('orders/counts (perf PR 2)', () => {
  it('parses the badges; a missing offline review count is null, never 0', () => {
    expect(parseOrderCounts({ pendingApproval: 2, open: 5, offlineReview: 1 })).toEqual({
      pendingApproval: 2,
      open: 5,
      offlineReview: 1,
    });
    expect(parseOrderCounts({ pendingApproval: 2, open: 5, offlineReview: null })).toEqual({
      pendingApproval: 2,
      open: 5,
      offlineReview: null,
    });
    expect(parseOrderCounts(null)).toEqual({ pendingApproval: 0, open: 0, offlineReview: null });
  });

  it('lives under the orders key, so order invalidations refresh it', () => {
    expect(ordersKeys.counts('b-1').slice(0, 3)).toEqual(ordersKeys.all('b-1'));
  });
});

describe('parseOrder expectedTender (CQ-15)', () => {
  it('reads the online guest’s pay-in-person choice from customerInfo', () => {
    const at = (paymentMethod: unknown) =>
      parseOrder({ id: 'o', customerInfo: { name: 'Asha', paymentMethod } }).expectedTender;
    expect(at('upi')).toBe('upi');
    expect(at('cash')).toBe('cash');
    expect(at('card')).toBe('card');
    expect(at('razorpay')).toBeNull();
    expect(at(undefined)).toBeNull();
    expect(parseOrder({ id: 'till' }).expectedTender).toBeNull();
  });
});
