/**
 * The stores' customers through `CustomerService` (so PII lands encrypted
 * in the `Customer` domain, with the blind index): retail customers on
 * made-up test phones, and the business buyers with their GSTIN and
 * address. Nothing else keeps a copy of a name or phone.
 */
import { oid, uid, type Ctx, type CustomerMap } from './context';
import type { DemoOutlet } from './spec';

async function retailCustomers(
  ctx: Ctx,
  store: { o: DemoOutlet; si: number },
): Promise<string[]> {
  const { first, last, perStore, phone } = ctx.spec.customers;
  const viewer = viewerOf(ctx, store.o);
  const out: string[] = [];
  for (let i = 0; i < perStore; i++) {
    const c = await ctx.svc.customers.create(
      oid(ctx, store.o.key),
      {
        name: `${first[(i + store.si) % first.length]} ${last[(i * 3 + store.si) % last.length]}`,
        phone: phone(store.si, i),
        tags: i % 5 === 0 ? ['vip'] : [],
      },
      viewer,
    );
    out.push((c.customer as { id: string }).id);
  }
  return out;
}

const viewerOf = (ctx: Ctx, o: DemoOutlet) => ({
  userId: uid(ctx, ctx.spec.outletTeam(o).manager),
  role: 'manager',
});

async function businessBuyers(ctx: Ctx, o: DemoOutlet): Promise<string[]> {
  const out: string[] = [];
  for (const b of ctx.spec.buyers.filter((x) => x.outlet === o.key)) {
    const c = await ctx.svc.customers.create(
      oid(ctx, o.key),
      {
        name: b.name,
        phone: b.phone,
        taxId: b.gstin,
        address: { ...b.address },
        tags: ['b2b'],
      },
      viewerOf(ctx, o),
    );
    out.push((c.customer as { id: string }).id);
  }
  return out;
}

export async function seedCustomers(ctx: Ctx): Promise<CustomerMap> {
  const out: CustomerMap = new Map();
  for (const [si, o] of ctx.stores.entries()) {
    out.set(o.key, {
      retail: await retailCustomers(ctx, { o, si }),
      b2b: await businessBuyers(ctx, o),
    });
  }
  return out;
}
