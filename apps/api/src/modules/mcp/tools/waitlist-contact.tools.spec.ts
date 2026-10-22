/* eslint-disable @typescript-eslint/no-unsafe-member-access -- parsed tool output is untyped JSON */
import { USER_ROLES } from '@ocopus/domain';
import { registerWaitlistTools } from './waitlist.tools';

/**
 * CX13 follow-up: the assistant's waitlist tools follow the Waitlist
 * screen's contact rule. Without `customers:export` (STAFF) the guest's
 * phone is its last four digits only; MANAGER+ see it in full.
 */
const entry = () => ({
  id: 'w-1',
  customerName: 'Priya',
  customerPhone: '+919876543210',
  partySize: 2,
  status: 'waiting',
});

function harness(permissions: string[], role?: string) {
  const handlers = new Map<
    string,
    (args: unknown) => Promise<{ content: { text: string }[] }>
  >();
  const server = {
    tool: (name: string, ...rest: unknown[]) => {
      handlers.set(name, rest[rest.length - 1] as never);
    },
  };
  const waitlistService = {
    getActiveQueue: jest.fn().mockResolvedValue([entry()]),
    addToWaitlist: jest.fn().mockResolvedValue(entry()),
    seatCustomer: jest.fn().mockResolvedValue(entry()),
    notifyCustomer: jest.fn().mockResolvedValue(entry()),
    cancelEntry: jest.fn().mockResolvedValue(entry()),
    markNoShow: jest.fn().mockResolvedValue(entry()),
    estimateWaitTime: jest.fn().mockResolvedValue(10),
  };
  const ctx = {
    businessId: 'biz-1',
    userId: 'u-1',
    role,
    hasScope: () => true,
    canDestruct: () => true,
    hasPermission: (p: string) => permissions.includes(p),
    audit: jest.fn().mockResolvedValue(undefined),
    waitlistService,
  };
  registerWaitlistTools(server as never, ctx as never);
  const call = async (name: string, args: unknown = {}) =>
    JSON.parse((await handlers.get(name)(args)).content[0].text) as Record<
      string,
      any
    >;
  return { call, ctx };
}

const PERMS = ['scheduling:read', 'scheduling:update', 'scheduling:create'];
const ENTRY_TOOLS: [string, unknown][] = [
  ['add-to-waitlist', { customerName: 'Priya', partySize: 2 }],
  ['seat-waitlist-customer', { entryId: 'w-1' }],
  ['notify-waitlist-customer', { entryId: 'w-1' }],
  ['cancel-waitlist-entry', { entryId: 'w-1' }],
  ['mark-waitlist-no-show', { entryId: 'w-1' }],
];

describe('assistant waitlist tools: guest contact by role (CX13 follow-up)', () => {
  it('STAFF (no customers:export) get the last four digits in the queue', async () => {
    const { call } = harness(PERMS, USER_ROLES.STAFF);
    const queue = await call('get-waitlist-queue');
    expect(queue[0]).toMatchObject({
      customerPhone: null,
      customerPhoneMasked: '•••• 3210',
    });
    expect(JSON.stringify(queue)).not.toContain('9876543210');
  });

  it.each(ENTRY_TOOLS)(
    'STAFF never read the full phone from %s',
    async (tool, args) => {
      const { call } = harness(PERMS, USER_ROLES.STAFF);
      const out = await call(tool, args);
      expect(out.customerPhoneMasked).toBe('•••• 3210');
      expect(JSON.stringify(out)).not.toContain('9876543210');
    },
  );

  it('MANAGER+ see the full phone', async () => {
    const { call } = harness(
      [...PERMS, 'customers:export'],
      USER_ROLES.MANAGER,
    );
    const queue = await call('get-waitlist-queue');
    expect(queue[0].customerPhone).toBe('+919876543210');
    const seated = await call('seat-waitlist-customer', { entryId: 'w-1' });
    expect(seated.customerPhone).toBe('+919876543210');
  });

  it('a key without customers:export reads like STAFF even for an owner', async () => {
    const { call } = harness(PERMS, USER_ROLES.RESTAURANT_OWNER);
    const queue = await call('get-waitlist-queue');
    expect(queue[0].customerPhone).toBeNull();
  });
});
