import { PUSH_EVENT_KEYS, USER_ROLES, type PushEventKey } from '@ocopus/domain';
import {
  inQuietHours,
  memberEligible,
  perUserCapDecision,
  resolveRecipients,
  type RecipientInput,
  type RecipientMember,
  type RecipientSubscription,
} from './push-recipients';

const OWNER: RecipientMember = {
  userId: 'u-owner',
  role: USER_ROLES.RESTAURANT_OWNER,
};
const FRANCHISE: RecipientMember = {
  userId: 'u-fr',
  role: USER_ROLES.FRANCHISE_OWNER,
};
const MANAGER: RecipientMember = { userId: 'u-mgr', role: USER_ROLES.MANAGER };
const STAFF: RecipientMember = { userId: 'u-staff', role: USER_ROLES.STAFF };
const STAFF2: RecipientMember = { userId: 'u-staff2', role: USER_ROLES.STAFF };
const ACCOUNTANT: RecipientMember = {
  userId: 'u-acct',
  role: USER_ROLES.ACCOUNTANT,
};
const EVERYONE = [OWNER, FRANCHISE, MANAGER, STAFF, STAFF2, ACCOUNTANT];

/** Every event explicitly ON for everyone: the role rules must still hold. */
const ALL_ON = Object.fromEntries(PUSH_EVENT_KEYS.map((k) => [k, true]));

function sub(
  userId: string,
  over: Partial<RecipientSubscription['prefs']> = {},
  id = `s-${userId}`,
): RecipientSubscription {
  return {
    id,
    userId,
    channel: 'fcm',
    prefs: {
      enabled: true,
      events: ALL_ON,
      quietStart: null,
      quietEnd: null,
      ...over,
    },
  };
}

const QR_ORDER = {
  orderSource: 'customer_qr',
  orderType: 'dine_in',
  staffId: null,
  acceptedById: null,
};
const ONLINE_ORDER = {
  orderSource: 'online',
  orderType: 'online',
  staffId: null,
  acceptedById: null,
};

function input(
  event: PushEventKey,
  over: Partial<RecipientInput> = {},
): RecipientInput {
  return {
    event,
    members: EVERYONE,
    subscriptions: EVERYONE.map((m) => sub(m.userId)),
    order: QR_ORDER,
    onShiftUserIds: new Set([STAFF.userId, STAFF2.userId]),
    openingHoursFallback: null,
    localMinutes: 12 * 60,
    ...over,
  };
}

const users = (r: { userId: string }[]) => r.map((x) => x.userId).sort();

describe('push recipients: role rules', () => {
  it('E7 (daily summary) never reaches STAFF or ACCOUNTANT, even with the toggle on', () => {
    const r = resolveRecipients(input('daily_summary', { order: null }));
    expect(users(r)).toEqual(
      [FRANCHISE.userId, MANAGER.userId, OWNER.userId].sort(),
    );
    expect(users(r)).not.toContain(STAFF.userId);
    expect(users(r)).not.toContain(ACCOUNTANT.userId);
  });

  it('E7 refuses STAFF and ACCOUNTANT in memberEligible regardless of order', () => {
    expect(memberEligible('daily_summary', STAFF, null)).toBe(false);
    expect(memberEligible('daily_summary', ACCOUNTANT, null)).toBe(false);
  });

  it('ACCOUNTANT gets no event at all today (no money-free operational alert is theirs)', () => {
    for (const event of PUSH_EVENT_KEYS) {
      expect(memberEligible(event, ACCOUNTANT, QR_ORDER)).toBe(false);
    }
  });

  it('E1 (QR order) goes to everyone who may accept a QR dine-in order: STAFF and up', () => {
    const r = resolveRecipients(input('qr_waiting'));
    expect(users(r)).toEqual(
      [OWNER, FRANCHISE, MANAGER, STAFF, STAFF2].map((m) => m.userId).sort(),
    );
  });

  it('E1 for an order only managers may decide leaves STAFF out (the accept predicate)', () => {
    const r = resolveRecipients(input('qr_waiting', { order: ONLINE_ORDER }));
    expect(users(r)).not.toContain(STAFF.userId);
  });

  it('E2 (waiting for a manager) is MANAGER and up', () => {
    const r = resolveRecipients(
      input('manager_approval', { order: ONLINE_ORDER }),
    );
    expect(users(r)).toEqual(
      [FRANCHISE.userId, MANAGER.userId, OWNER.userId].sort(),
    );
  });

  it('E3 (order ready) reaches only the waiter: the acceptor of a QR order', () => {
    const order = { ...QR_ORDER, acceptedById: STAFF2.userId };
    expect(users(resolveRecipients(input('order_ready', { order })))).toEqual([
      STAFF2.userId,
    ]);
  });

  it('E3 for a till order reaches its staffId', () => {
    const order = {
      orderSource: 'pos',
      orderType: 'dine_in',
      staffId: STAFF.userId,
      acceptedById: null,
    };
    expect(users(resolveRecipients(input('order_ready', { order })))).toEqual([
      STAFF.userId,
    ]);
  });

  it('E3 is never sent to whoever marked it ready (self-suppression)', () => {
    const order = { ...QR_ORDER, acceptedById: STAFF.userId };
    expect(
      resolveRecipients(
        input('order_ready', { order, actorUserId: STAFF.userId }),
      ),
    ).toEqual([]);
  });

  it('E4 (count variance) is owners only', () => {
    expect(
      users(resolveRecipients(input('count_variance', { order: null }))),
    ).toEqual([FRANCHISE.userId, OWNER.userId].sort());
  });

  it('E5 (low stock) needs MANAGER+ with inventory:read', () => {
    const revoked = { ...MANAGER, permissions: ['operations:read'] };
    const r = resolveRecipients(
      input('low_stock', { order: null, members: [OWNER, revoked, STAFF] }),
    );
    expect(users(r)).toEqual([OWNER.userId]);
  });

  it('E6 (table call) goes to STAFF on shift only', () => {
    const r = resolveRecipients(
      input('waiter_call', {
        order: null,
        onShiftUserIds: new Set([STAFF.userId]),
      }),
    );
    expect(users(r)).toEqual([STAFF.userId]);
  });

  it('E9 (device attention) is MANAGER and up', () => {
    expect(
      users(resolveRecipients(input('device_attention', { order: null }))),
    ).toEqual([FRANCHISE.userId, MANAGER.userId, OWNER.userId].sort());
  });
});

describe('push recipients: shift rule, prefs and quiet hours', () => {
  it('STAFF off shift get no E1; managers do', () => {
    const r = resolveRecipients(
      input('qr_waiting', { onShiftUserIds: new Set() }),
    );
    expect(users(r)).not.toContain(STAFF.userId);
    expect(users(r)).toContain(MANAGER.userId);
  });

  it('falls back to opening hours when the business does not use clock-in', () => {
    const closed = resolveRecipients(
      input('qr_waiting', {
        onShiftUserIds: new Set(),
        openingHoursFallback: false,
      }),
    );
    expect(users(closed)).not.toContain(STAFF.userId);
    const open = resolveRecipients(
      input('qr_waiting', {
        onShiftUserIds: new Set(),
        openingHoursFallback: true,
      }),
    );
    expect(users(open)).toContain(STAFF.userId);
  });

  it('a device with the business switched off, or no row, gets nothing', () => {
    const subs = [
      sub(OWNER.userId, { enabled: false }),
      { ...sub(MANAGER.userId), prefs: null },
    ];
    expect(
      resolveRecipients(
        input('count_variance', { order: null, subscriptions: subs }),
      ),
    ).toEqual([]);
  });

  it('uses the role default when the toggle was never set, the explicit value otherwise', () => {
    const unset = [sub(MANAGER.userId, { events: {} })];
    // E5 is off by default.
    expect(
      resolveRecipients(
        input('low_stock', { order: null, subscriptions: unset }),
      ),
    ).toEqual([]);
    const on = [sub(MANAGER.userId, { events: { low_stock: true } })];
    expect(
      resolveRecipients(input('low_stock', { order: null, subscriptions: on })),
    ).toHaveLength(1);
    const off = [sub(MANAGER.userId, { events: { qr_waiting: false } })];
    expect(
      resolveRecipients(input('qr_waiting', { subscriptions: off })),
    ).toEqual([]);
  });

  it('E7 defaults on for owners only (a manager must opt in)', () => {
    const subs = [
      sub(OWNER.userId, { events: {} }),
      sub(MANAGER.userId, { events: {} }),
    ];
    expect(
      users(
        resolveRecipients(
          input('daily_summary', { order: null, subscriptions: subs }),
        ),
      ),
    ).toEqual([OWNER.userId]);
  });

  it('quiet hours across midnight (22:00–07:00) silence the device', () => {
    const subs = [
      sub(OWNER.userId, { quietStart: '22:00', quietEnd: '07:00' }),
    ];
    const at = (h: number, m = 0) =>
      resolveRecipients(
        input('count_variance', {
          order: null,
          subscriptions: subs,
          localMinutes: h * 60 + m,
        }),
      );
    expect(at(23)).toEqual([]);
    expect(at(3)).toEqual([]);
    expect(at(6, 59)).toEqual([]);
    expect(at(7)).toHaveLength(1);
    expect(at(21, 59)).toHaveLength(1);
  });

  it('inQuietHours: same-day window, empty and degenerate windows', () => {
    expect(inQuietHours('13:00', '15:00', 14 * 60)).toBe(true);
    expect(inQuietHours('13:00', '15:00', 15 * 60)).toBe(false);
    expect(inQuietHours(null, null, 0)).toBe(false);
    expect(inQuietHours('10:00', '10:00', 600)).toBe(false);
  });

  it('removed or suspended members are simply absent (the caller passes active rows only)', () => {
    const r = resolveRecipients(
      input('count_variance', { order: null, members: [FRANCHISE] }),
    );
    expect(users(r)).toEqual([FRANCHISE.userId]);
  });

  it('a user with two devices gets both, each once', () => {
    const subs = [
      sub(OWNER.userId, {}, 'a'),
      sub(OWNER.userId, {}, 'b'),
      sub(OWNER.userId, {}, 'a'),
    ];
    expect(
      resolveRecipients(
        input('count_variance', { order: null, subscriptions: subs }),
      ),
    ).toHaveLength(2);
  });
});

describe('per-user cap', () => {
  it('sends up to 30, summarises the 31st, drops the rest; fails open', () => {
    expect(perUserCapDecision(1)).toBe('send');
    expect(perUserCapDecision(30)).toBe('send');
    expect(perUserCapDecision(31)).toBe('summary');
    expect(perUserCapDecision(32)).toBe('drop');
    expect(perUserCapDecision(null)).toBe('send');
  });
});
