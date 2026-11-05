/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- real-DB benchmark: narrowing after expects */
// RX-18 benchmark (retail-erp-plan §6 Lane C, CAT-10b): what a till and the
// LAN hub pay per menu refresh BEFORE (a full `GET …/menu` every time, the
// whole copy re-parsed and re-stored) and AFTER (`GET …/menu/changes` since
// the held revision, folded with `foldMenuDelta`; nothing stored when nothing
// moved), on the RX-15 retail demo seed (`pnpm --filter api seed:retail-demo`,
// Trendz Fashion: 9 outlets x 350 variants = 3,150 variants on pos_test).
//
// Per the store with the most variants it reports:
//   - payload: JSON and gzip bytes of the full menu vs the delta (nothing
//     changed / one variant price edit);
//   - server time: GET menu cold + warm vs the changes read;
//   - client time: JSON.parse of what came, the fold, and the read-cache write
//     (JSON.stringify + AES-GCM, what IndexedDB gets on the web) that an
//     unchanged answer now skips;
//   - hub: the runtime's work (Node `vm` over hub-runtime.js, a stand-in for
//     the hub's QuickJS): projectMenu + setContext of the full menu vs
//     syncMenu of the delta.
// The edit is reverted afterwards (two revisions on the demo store).
//
// Opt-in twice: pos_test AND RX18_BENCH=1, with the demo seeded.
//
//   RX18_BENCH=1 pnpm --filter api exec jest --config ./test/jest-e2e.json \
//     test/catalog-delta-clients-bench.e2e-spec.ts --forceExit
import { randomBytes, webcrypto } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import vm from 'vm';
import { gzipSync } from 'zlib';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { Logger } from '@nestjs/common';
import {
  applyCatalogDelta,
  compareMenuItems,
  foldMenuDelta,
  type CatalogDeltaChanges,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { MenuService } from 'src/modules/menu/menu.service';
import { MenuController } from 'src/modules/menu/menu.controller';
import { MenuVariantService } from 'src/modules/menu/menu-variant.service';
import type { MenuResponse } from 'src/modules/menu/interfaces';
import { CatalogReader, CatalogRepository } from 'src/modules/catalog';
import { AuditLogService } from 'src/lib/common';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url) && process.env.RX18_BENCH === '1';
const d = enabled ? describe : describe.skip;

type Menu = MenuResponse & Record<string, unknown>;
const RUNS = Number(process.env.RX18_BENCH_RUNS ?? 15);
const HUB_RUNTIME = join(
  __dirname,
  '../../desktop/src-tauri/src/hub/hub-runtime.js',
);

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
async function time<T>(
  fn: () => Promise<T> | T,
  n = RUNS,
): Promise<{ ms: number; out: T }> {
  const xs: number[] = [];
  let out!: T;
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    out = await fn();
    xs.push(performance.now() - t);
  }
  return { ms: Math.round(median(xs) * 100) / 100, out };
}
const kb = (n: number) => Math.round(n / 102.4) / 10;
const sizes = (v: unknown) => {
  const json = JSON.stringify(v);
  return {
    jsonKB: kb(Buffer.byteLength(json)),
    gzipKB: kb(gzipSync(json).byteLength),
  };
};
const canonical = (m: Menu) => ({
  ...m,
  items: [...m.items].sort(compareMenuItems),
});

d('RX-18 delta catalog clients benchmark (retail demo, pos_test)', () => {
  let prisma: PrismaService;
  let menu: MenuService;
  let variants: MenuVariantService;
  let controller: MenuController;
  let revert: (() => Promise<unknown>) | null = null;

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    const repo = new CatalogRepository(prisma);
    const reader = new CatalogReader(prisma);
    const emitter = { emit: () => true } as never;
    menu = new MenuService(
      prisma,
      {
        uploadImage: () => Promise.resolve({ url: 'https://cdn/x.webp' }),
      } as never,
      {
        saveLegacyIngredients: () => Promise.resolve(undefined),
        deleteForMenuItem: () => Promise.resolve(undefined),
        deleteForOptions: () => Promise.resolve(undefined),
      } as never,
      { create: () => Promise.resolve(undefined) } as never,
      emitter,
      repo,
      reader,
    );
    variants = new MenuVariantService(
      repo,
      reader,
      new AuditLogService(prisma),
      emitter,
    );
    controller = new MenuController(menu, {} as never);
  });

  afterAll(async () => {
    await revert?.();
    await prisma?.$disconnect();
  });

  it('full refresh vs delta refresh', async () => {
    const outlets = await prisma.$queryRaw<
      { id: string; slug: string; variants: number }[]
    >`
      SELECT b.id, b.slug, count(v.id)::int AS variants
        FROM businesses b
        JOIN catalogs c ON c.business_id = b.id
        JOIN catalog_variants v ON v.catalog_id = c.id
       WHERE b.slug LIKE 'trendz-%'
       GROUP BY b.id, b.slug
       ORDER BY variants DESC, b.slug`;
    expect(outlets.length).toBeGreaterThan(0);
    const total = outlets.reduce((n, o) => n + o.variants, 0);
    const shop = outlets[0];
    const staff = { role: 'staff' } as never;
    const req = { headers: { 'x-ocopus-app-version': '2' } } as never;
    const owner = await prisma.business.findUniqueOrThrow({
      where: { id: shop.id },
      select: { ownerId: true },
    });

    // BEFORE: every refresh is the full menu.
    const coldReader = await time(
      () =>
        new MenuController(
          new MenuService(
            prisma,
            {} as never,
            {} as never,
            {} as never,
            { emit: () => true } as never,
            new CatalogRepository(prisma),
            new CatalogReader(prisma),
          ),
          {} as never,
        ).getMenu(shop.id, staff, req),
      5,
    );
    await controller.getMenu(shop.id, staff, req); // warm the cache
    const fullWarm = await time(() => controller.getMenu(shop.id, staff, req));
    const held = JSON.parse(JSON.stringify(fullWarm.out)) as Menu;
    const fullText = JSON.stringify(fullWarm.out);
    const parseFull = await time(() => JSON.parse(fullText) as Menu);

    // The read-cache write a full refresh paid each time (web: AES-GCM).
    const key = await webcrypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt'],
    );
    const persist = await time(async () => {
      const plain = new TextEncoder().encode(JSON.stringify(held));
      await webcrypto.subtle.encrypt(
        { name: 'AES-GCM', iv: webcrypto.getRandomValues(new Uint8Array(12)) },
        key,
        plain,
      );
    });

    // AFTER, nothing changed: one small changes read, the held object back.
    const emptyRead = await time(() =>
      controller.getMenuChanges(shop.id, { since: held.revision }, staff, req),
    );
    const emptyText = JSON.stringify(emptyRead.out);
    const emptyFold = await time(() =>
      foldMenuDelta(held, JSON.parse(emptyText)),
    );
    expect(emptyFold.out.kind).toBe('unchanged');

    // AFTER, one variant price edit.
    const style = held.items.find(
      (i) => Array.isArray(i.variants) && i.variants.length > 0,
    )!;
    const variant = style.variants![0] as { id: string; price?: number };
    const before = variant.price ?? style.price;
    await variants.updateVariant(
      shop.id,
      style.id,
      variant.id,
      // Below MRP (the demo prices at MRP - 1).
      { price: before - 1 } as never,
      owner.ownerId,
    );
    // The demo's price goes back in afterAll, even when an expect fails.
    revert = () =>
      variants.updateVariant(
        shop.id,
        style.id,
        variant.id,
        { price: before } as never,
        owner.ownerId,
      );
    const editRead = await time(() =>
      controller.getMenuChanges(shop.id, { since: held.revision }, staff, req),
    );
    const editText = JSON.stringify(editRead.out);
    const editFold = await time(() =>
      foldMenuDelta(held, JSON.parse(editText)),
    );
    expect(editFold.out.kind).toBe('applied');
    const after = JSON.parse(
      JSON.stringify(await controller.getMenu(shop.id, staff, req)),
    ) as Menu;
    const folded = (editFold.out as { menu: Menu }).menu;
    expect(canonical(folded)).toEqual(canonical(after));
    expect(
      canonical(
        applyCatalogDelta(held, editRead.out as unknown as CatalogDeltaChanges),
      ),
    ).toEqual(canonical(after));

    // Hub: the runtime's work per refresh (Node vm over the bundle).
    const sandbox: Record<string, unknown> = {};
    vm.createContext(sandbox);
    vm.runInContext(readFileSync(HUB_RUNTIME, 'utf8'), sandbox);
    const rt = sandbox.LunaHub as {
      setContext(m: string, k: string): number;
      projectMenu(m: string): string;
      syncMenu(d: string): string;
    };
    const kit = JSON.stringify({ tax: { mode: 'flat' }, flatRate: 0 });
    const hubFull = await time(() =>
      rt.setContext(rt.projectMenu(fullText), kit),
    );
    rt.setContext(rt.projectMenu(fullText), kit);
    const hubEmpty = await time(() => rt.syncMenu(emptyText));
    const hubEdit: number[] = [];
    let editAnswer = '';
    for (let i = 0; i < 5; i++) {
      rt.setContext(rt.projectMenu(fullText), kit);
      const t = performance.now();
      editAnswer = rt.syncMenu(editText);
      hubEdit.push(performance.now() - t);
    }
    expect(hubEmpty.out).toBe('=');
    expect(editAnswer.startsWith('{')).toBe(true);

    const report = {
      seed: {
        outlets: outlets.length,
        variantsTotal: total,
        store: shop.slug,
        storeVariants: shop.variants,
        storeItems: held.items.length,
      },
      payload: {
        fullMenu: sizes(fullWarm.out),
        deltaNothingChanged: sizes(emptyRead.out),
        deltaOneVariantEdit: sizes(editRead.out),
      },
      serverMs: {
        getMenuCold: coldReader.ms,
        getMenuWarm: fullWarm.ms,
        changesNothingChanged: emptyRead.ms,
        changesOneEdit: editRead.ms,
      },
      tillMs: {
        before_parseFull: parseFull.ms,
        before_persistWrite: persist.ms,
        after_parseAndFoldUnchanged: emptyFold.ms,
        after_parseAndFoldEdit: editFold.ms,
        after_persistWriteUnchanged: 0,
        after_persistWriteEdit: persist.ms,
      },
      hubRuntimeMs: {
        before_projectAndSetFull: hubFull.ms,
        after_syncUnchanged: hubEmpty.ms,
        after_syncEdit: Math.round(median(hubEdit) * 100) / 100,
      },
    };
    process.stdout.write(
      `RX-18 bench ${JSON.stringify(report, null, 2)}${String.fromCharCode(10)}`,
    );
  }, 600_000);
});
