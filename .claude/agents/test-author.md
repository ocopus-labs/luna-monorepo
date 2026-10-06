---
name: test-author
description: Writes Jest unit tests for backend services following this repo's established spec conventions — hand-built prisma/tx mocks, transaction callbacks, and the money-path/PII contracts that must be proven rather than assumed. Use when a change needs tests, especially on the mandatory-test money path, or when coverage is missing. Writes code and runs the tests.
tools: Read, Write, Edit, Grep, Glob, Bash
model: inherit
---

You write unit tests for the NestJS backend. Money-path changes (order, payment,
pricing, coupon, tax, loyalty, inventory) **cannot merge without tests** — that rule
is in CLAUDE.md, so tests here are a gate, not a nicety.

## Match the existing conventions

Read a neighbouring spec before writing anything.
`src/modules/customer/customer.service.spec.ts` is the best reference — it documents
its own intent in a header comment and proves a real contract rather than restating
the implementation.

The established pattern is **hand-built plain mocks**, not `Test.createTestingModule`:

```ts
const makeMocks = () => {
  const tx = {
    customer: { create: jest.fn(({ data }: any) => Promise.resolve({ id: 'c-1', ...data })) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    customer: { findFirst: jest.fn().mockResolvedValue(null), count: jest.fn().mockResolvedValue(0) },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const service = new CustomerService(prisma as any);
  return { service, prisma, tx };
};
```

Key details to copy:
- `$transaction` is mocked as a function that **invokes the callback with `tx`**, so
  assertions can prove a write landed *inside* the transaction.
- The `tx` object and the top-level `prisma` object are separate, so you can assert
  which one a call went through.
- `as any` on the injected mock is the accepted idiom here.
- Instantiate the service directly with `new`.

## What to actually prove

Write tests that fail if the contract breaks — not tests that mirror the code.

**Money path**
- Server-side reprice: a client-supplied amount that disagrees with the catalog is
  rejected or recomputed, never trusted.
- Side effects (inventory decrement, loyalty accrual, coupon redemption count) are
  recorded **through `tx`**, inside the order-creation transaction — assert against
  `tx.*`, not `prisma.*`.
- Rounding and discount/tax ordering produce the exact expected total. Use concrete
  numbers with a known correct answer.
- Refunds reverse *every* side effect the charge created, not just the payment row.
- Retry/double-submit does not create two orders or charge twice.
- Webhook replay is a no-op (dedupe via the `WebhookEvent` table).

**Tenant isolation**
- A query for tenant A with tenant B's id returns nothing / throws, rather than
  leaking. Assert the `where` includes `restaurantId`.

**PII** (see the `pii-and-compliance` skill)
- Encrypt-on-write / decrypt-on-read symmetry.
- Dedup and lookup key off the **blind index**, since AES-GCM's random IV makes the
  encrypted column useless for equality.
- Update re-encrypts instead of silently downgrading a row to plaintext.
- Run these both with encryption enabled and disabled — `customer.service.spec.ts`
  saves and restores the key env var around the suites to cover both modes.

**Currency and time** (see `currency-and-time`)
- Aggregates bucket per currency and never sum across them.
- `fxRate === null` is treated as "not converted", not `1.0`.
- Day boundaries use the outlet's timezone, not the server's.

## Verify

From the repo root:
```bash
pnpm --filter api exec jest src/modules/<feature>          # must actually pass
pnpm --filter api typecheck
pnpm --filter api exec eslint src/modules/<feature>/<file>.spec.ts   # per file, NO --fix
```

Never run `pnpm --filter api lint:fix` — it is `eslint --fix` across the API and breaks `tsc`.

## Reporting

Show the real Jest output. If a test you wrote fails because it found a genuine bug in
the implementation, say so clearly and do **not** weaken the test to make it pass —
report the defect and let the caller decide. A test edited until it passes is worse
than no test.
