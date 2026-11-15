import { randomUUID } from 'crypto';
import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { CATALOG_CHANGE_SCOPES } from '@ocopus/domain';
import { Prisma } from '@prisma/client';
import { emitCatalogChanged } from 'src/lib/events/catalog.events';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import {
  FRANCHISE_ROLES,
  hqScope,
  recordFranchiseAudit,
  type HqScope,
} from 'src/lib/franchise';
import { TenantContext } from 'src/lib/tenant';
import {
  assertStyleCodeFree,
  BrandCatalogRepository,
  CatalogAdoptRepository,
  CatalogRepository,
  catalogWriteError,
  type BrandCatalogInfo,
} from 'src/modules/catalog';
import {
  inventoryFlagsOf,
  StockAvailabilityService,
  type InventoryFlags,
} from 'src/modules/inventory';
import { PrismaService } from 'src/modules/prisma';
import {
  brandAdditions,
  decideMatch,
  decideShare,
  withRecipes,
  type MatchRequest,
  type PlannedLinkWithRecipes,
  type ShareBlocker,
  type ShareDecision,
  type ShareRequest,
  type ShareWorld,
} from './brand-share-plan';
import { loadLinkRecipes, loadShareWorld } from './brand-share-world';
import {
  emptyView,
  present,
  type Planned,
  type ShareView,
} from './brand-share-view';
import { FranchiseService } from './franchise.service';

/** One share/match locks the brand row, then every outlet head (§3.5). */
const SHARE_TX = { timeout: 120_000, maxWait: 10_000 } as const;
/** Links one match call writes; the rest come with the next call. */
export const MATCH_BATCH = 100;
type Db = Prisma.TransactionClient;
type AuditContext = { ipAddress?: string; userAgent?: string };
type StockChanges = Awaited<ReturnType<StockAvailabilityService['recompute']>>;

/**
 * ML-5 "Share with all locations" (VE-1): HQ turns outlet items into brand
 * items and links each outlet's copy of the same product to them, so a
 * chain's catalogue isn't typed again per store (design:
 * tmp-inv/qa-customers/ml5/design.md).
 *
 * Isolation: franchise owners only (`validateFranchiseAccess` OWNER, then
 * `hqScope` with the same roles); outlets come only from that scope (a body
 * id outside it is 404 for the source and ignored as a sibling); HQ writes
 * an outlet's own catalog only where it owns it or a franchisee gave it
 * manager access. Every read and write names its outlet's business id.
 *
 * One transaction per apply, in the §3.5 lock order: the brand catalog row,
 * then every outlet head of the scope in id order; the plan is re-made
 * under those locks (409 `CATALOG_SHARE_REFUSED` on any blocker, nothing
 * written); then each outlet's linked items are archived (freeing their
 * codes), the brand rows written, recipes / favorites / aliases moved,
 * price overrides written and stock states recomputed, with a tenant audit
 * row per outlet and a franchise audit row. Events go out after commit.
 */
@Injectable()
export class BrandShareService {
  constructor(
    private readonly franchises: FranchiseService,
    private readonly prisma: PrismaService,
    private readonly brand: BrandCatalogRepository,
    private readonly catalog: CatalogRepository,
    private readonly adopter: CatalogAdoptRepository,
    private readonly availability: StockAvailabilityService,
    private readonly events: EventEmitter2,
  ) {}

  private async ownerScope(caller: Caller) {
    await this.franchises.validateFranchiseAccess(
      caller.userId,
      caller.franchiseId,
      FRANCHISE_ROLES.OWNER,
    );
    return hqScope(this.prisma, caller.franchiseId, caller.userId, {
      roles: FRANCHISE_ROLES.OWNER,
    });
  }

  private async plan(
    db: Db,
    from: PlanSource,
    decide: (w: ShareWorld) => ShareDecision,
  ): Promise<Planned> {
    const world = await loadShareWorld(
      db,
      from.scope,
      from.brand,
      from.currency,
    );
    const decision = decide(world);
    const recipes = await loadLinkRecipes(db, decision.links);
    const names = new Map(world.outlets.map((o) => [o.businessId, o.name]));
    const r = withRecipes(
      decision.links,
      (b) => recipes.get(b) ?? [],
      (b) => names.get(b) ?? b,
    );
    return {
      world,
      decision,
      links: r.links,
      blockers: [...decision.blockers, ...r.blockers],
    };
  }

  private readOnly<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return TenantContext.runCrossTenant(() =>
      this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        return fn(tx);
      }, SHARE_TX),
    );
  }

  /**
   * ML-5 brand import: franchise owner (and the RX-36 write gate when
   * `write`), then the brand catalog (404 when the brand has none yet).
   */
  async importAccess(
    caller: Caller,
    write: boolean,
  ): Promise<BrandCatalogInfo> {
    await this.franchises.validateFranchiseAccess(
      caller.userId,
      caller.franchiseId,
      FRANCHISE_ROLES.OWNER,
    );
    if (write) {
      await this.franchises.assertHqWritable(caller.franchiseId, caller.userId);
    }
    const brand = await this.brand.findBrandCatalog(caller.franchiseId);
    if (!brand) {
      throw new NotFoundException(
        'This brand has no catalogue yet. Start it first.',
      );
    }
    return brand;
  }

  // ── Share ─────────────────────────────────────────────────────────────

  async previewShare(caller: Caller, req: ShareRequest): Promise<ShareView> {
    const scope = await this.ownerScope(caller);
    const source = sourceOf(scope, req.businessId);
    return this.readOnly(async (tx) => {
      const brand = await this.brand.findBrandCatalog(caller.franchiseId, tx);
      const currency = brand?.currency ?? source.currency;
      const planned = await this.plan(tx, { scope, brand, currency }, (w) =>
        decideShare(w, req, { newId: randomUUID, now: nowIso() }),
      );
      return present(planned, { share: true });
    });
  }

  async share(
    caller: Caller,
    req: ShareRequest & Accepted,
    ctx: AuditContext = {},
  ): Promise<ShareView> {
    const scope = await this.ownerScope(caller);
    const source = sourceOf(scope, req.businessId);
    await this.franchises.assertHqWritable(caller.franchiseId, caller.userId);
    const flags = await this.flagsOf(scope);
    return this.write(scope, async (tx) => {
      const brand = await this.lockOrCreateBrand(tx, {
        franchiseId: caller.franchiseId,
        currency: source.currency,
      });
      const now = nowIso();
      const planned = await this.lockedPlan(
        tx,
        { scope, brand, currency: brand.currency },
        {
          decide: (w) => decideShare(w, req, { newId: randomUUID, now }),
          share: true,
          planHash: req.planHash,
        },
      );
      return this.applyInTx(tx, {
        ...caller,
        brandCatalogId: brand.id,
        planned,
        links: planned.links,
        ctx,
        flags,
        action: 'shared',
      });
    });
  }

  // ── Match ─────────────────────────────────────────────────────────────

  async previewMatch(caller: Caller, req: MatchRequest): Promise<ShareView> {
    const scope = await this.ownerScope(caller);
    return this.readOnly(async (tx) => {
      const brand = await this.brand.findBrandCatalog(caller.franchiseId, tx);
      if (!brand) return emptyView();
      const planned = await this.plan(
        tx,
        { scope, brand, currency: brand.currency },
        (w) => decideMatch(w, req),
      );
      return present(planned, { share: false });
    });
  }

  async match(
    caller: Caller,
    req: MatchRequest & Accepted,
    ctx: AuditContext = {},
  ): Promise<ShareView> {
    const scope = await this.ownerScope(caller);
    await this.franchises.assertHqWritable(caller.franchiseId, caller.userId);
    const flags = await this.flagsOf(scope);
    return this.write(scope, async (tx) => {
      const brand = await this.brand.findBrandCatalog(caller.franchiseId, tx, {
        lock: 'update',
      });
      if (!brand) {
        return { view: emptyView(), revisions: new Map(), stock: new Map() };
      }
      const planned = await this.lockedPlan(
        tx,
        { scope, brand, currency: brand.currency },
        {
          decide: (w) => decideMatch(w, req),
          share: false,
          planHash: req.planHash,
        },
      );
      const batch = planned.links.slice(0, MATCH_BATCH);
      return this.applyInTx(tx, {
        ...caller,
        brandCatalogId: brand.id,
        planned,
        links: batch,
        rest: planned.links.slice(batch.length),
        ctx,
        flags,
        action: 'matched',
      });
    });
  }

  /**
   * The plan an apply writes, tied to its preview (review H4, T-L1): made
   * under the brand lock and checked against the preview's `planHash`;
   * then only the outlets it writes have their heads locked (id order,
   * §3.5) and it is made again under those locks and checked again. A
   * changed plan is 409 `CATALOG_SHARE_PLAN_CHANGED` (look again); a
   * blocker 409 `CATALOG_SHARE_REFUSED`. Nothing is written either way.
   */
  private async lockedPlan(
    tx: Db,
    from: PlanSource,
    how: {
      decide: (w: ShareWorld) => ShareDecision;
      share: boolean;
      planHash: string;
    },
  ): Promise<Planned> {
    const first = await this.plan(tx, from, how.decide);
    assertSamePlan(present(first, { share: how.share }).planHash, how.planHash);
    const touched = [...new Set(first.links.map((l) => l.businessId))].sort();
    for (const id of touched) await this.catalog.lockHeadInTx(tx, id);
    const planned = await this.plan(tx, from, how.decide);
    assertSamePlan(
      present(planned, { share: how.share }).planHash,
      how.planHash,
    );
    refuseOn(planned.blockers);
    return planned;
  }

  // ── Writes ────────────────────────────────────────────────────────────

  /** Run the apply, then announce what moved (after commit only). */
  private async write(
    scope: HqScope,
    fn: (tx: Db) => Promise<ApplyOutcome>,
  ): Promise<ShareView> {
    const out = await TenantContext.runCrossTenant(() =>
      this.prisma.$transaction(fn, SHARE_TX),
    ).catch((e: unknown) => {
      throw catalogWriteError(e);
    });
    for (const [businessId, revision] of out.revisions) {
      emitCatalogChanged(
        this.events,
        businessId,
        revision,
        CATALOG_CHANGE_SCOPES,
      );
    }
    for (const [businessId, changes] of out.stock) {
      if (scope.byId.has(businessId) && changes.length) {
        emitCatalogStockState(this.events, businessId, changes);
      }
    }
    return out.view;
  }

  private async flagsOf(scope: HqScope): Promise<Map<string, InventoryFlags>> {
    const rows = await TenantContext.runCrossTenant(() =>
      this.prisma.business.findMany({
        where: { id: { in: scope.ids } },
        select: { id: true, enabledFeatures: true, settings: true },
      }),
    );
    return new Map(rows.map((r) => [r.id, inventoryFlagsOf(r)]));
  }

  /** The brand row FOR UPDATE; created in `currency` first when the brand has none. */
  private async lockOrCreateBrand(
    tx: Db,
    want: { franchiseId: string; currency: string },
  ): Promise<BrandCatalogInfo> {
    const lock = { lock: 'update' } as const;
    const found = await this.brand.findBrandCatalog(want.franchiseId, tx, lock);
    if (found) return found;
    await this.brand.createBrandCatalogInTx(tx, want);
    const made = await this.brand.findBrandCatalog(want.franchiseId, tx, lock);
    if (!made) throw new Error('brand catalog vanished under lock');
    return made;
  }

  private async applyInTx(tx: Db, w: ApplyContext): Promise<ApplyOutcome> {
    const run = new ApplyRun(tx, w, {
      catalog: this.catalog,
      brand: this.brand,
      adopter: this.adopter,
      availability: this.availability,
    });
    await run.archiveLinked();
    await run.writeBrandRows();
    for (const l of w.links) await run.link(l);
    const stock = await run.finishOutlets();
    await run.franchiseAudit();
    return {
      view: present(
        { ...w.planned, links: [...w.links] },
        { share: w.action === 'shared', rest: w.rest },
      ),
      revisions: run.revisions,
      stock,
    };
  }
}

/** The source outlet, from the scope only (404 never confirms it exists). */
function sourceOf(scope: HqScope, businessId: string) {
  const source = scope.byId.get(businessId);
  if (!source) {
    throw new NotFoundException('Business not found in this franchise');
  }
  return source;
}

interface ApplyDeps {
  catalog: CatalogRepository;
  brand: BrandCatalogRepository;
  adopter: CatalogAdoptRepository;
  availability: StockAvailabilityService;
}

/**
 * One apply's writes, in order, inside its transaction: archive the linked
 * local items (codes freed), write the brand rows, move each link's
 * recipes / favorites / alias and keep its prices, then per outlet the
 * stock states and the tenant audit row; the franchise audit row last.
 * Tracks each outlet's newest revision for `catalog:changed`.
 */
class ApplyRun {
  readonly revisions = new Map<string, number>();
  private readonly byOutlet: Map<string, PlannedLinkWithRecipes[]>;

  constructor(
    private readonly tx: Db,
    private readonly w: ApplyContext,
    private readonly deps: ApplyDeps,
  ) {
    this.byOutlet = groupLinks(w.links);
  }

  private bump(businessId: string, revision: number | undefined) {
    if (revision === undefined) return;
    const now = this.revisions.get(businessId) ?? 0;
    this.revisions.set(businessId, Math.max(now, revision));
  }

  async archiveLinked(): Promise<void> {
    for (const [businessId, own] of this.byOutlet) {
      const ids = new Set(own.map((l) => l.local.id));
      const out = await this.deps.catalog.writeInExistingTx(
        this.tx,
        businessId,
        (d) => archiveItems(d, ids),
      );
      this.bump(businessId, out.revision);
    }
  }

  async writeBrandRows(): Promise<void> {
    if (!this.w.planned.decision.copies.length) return;
    const add = brandAdditions(this.w.planned.decision.copies);
    const out = await this.deps.brand.writeBrandInExistingTx(
      this.tx,
      this.w.franchiseId,
      (draft) => {
        draft.categories.push(...add.categories);
        draft.modifierGroups.push(...add.groups);
        for (const item of add.items) {
          assertStyleCodeFree(draft.items, item.id, item.styleCode);
          draft.items.push(item);
        }
        return add.items.length;
      },
    );
    for (const m of out.members) this.bump(m.businessId, m.revision);
  }

  async link(l: PlannedLinkWithRecipes): Promise<void> {
    await this.deps.adopter.moveLinkInTx(this.tx, {
      businessId: l.businessId,
      localItemId: l.local.id,
      brandItemId: l.target.id,
      brandCatalogId: this.w.brandCatalogId,
      recipes: l.recipes,
      optionMap: l.optionMap,
      userId: this.w.userId,
    });
    // H3: the outlet's library add-on recipes onto the brand options.
    await this.deps.adopter.copyOptionRecipesInTx(
      this.tx,
      l.businessId,
      l.libraryRecipes,
      this.w.userId,
    );
    // C1, C2, H1: the full override state that keeps what the outlet
    // charges and shows today (price null / isAvailable null clear).
    for (const o of l.keep.overrides) {
      const revision = await this.deps.catalog.writeOverrideInTx(
        this.tx,
        l.businessId,
        {
          catalogId: this.w.brandCatalogId,
          targetKind: o.targetKind,
          targetId: o.targetId,
          price: o.price,
          isAvailable: o.isAvailable,
          hidden: false,
          updatedBy: this.w.userId,
        },
      );
      this.bump(l.businessId, revision);
    }
  }

  /** Stock states of both ids and the tenant audit row, per outlet. */
  async finishOutlets(): Promise<Map<string, StockChanges>> {
    const stock = new Map<string, StockChanges>();
    for (const [businessId, own] of this.byOutlet) {
      const flags = this.w.flags.get(businessId);
      const changes = await this.deps.availability.recompute(
        this.tx,
        businessId,
        { menuItemIds: own.flatMap((l) => [l.local.id, l.target.id]) },
        flags?.settings.lowPortionThreshold ?? 0,
      );
      stock.set(businessId, flags?.enabled ? changes : []);
      await this.tx.auditLog.create({
        data: {
          businessId,
          userId: this.w.userId,
          action: `catalog.brand_${this.w.action}`,
          resource: 'menu',
          resourceId: businessId,
          details: {
            franchiseId: this.w.franchiseId,
            links: own.map((l) => ({
              localItemId: l.local.id,
              brandItemId: l.target.id,
            })),
            revision: this.revisions.get(businessId) ?? null,
          } as object,
          ipAddress: this.w.ctx.ipAddress,
          userAgent: this.w.ctx.userAgent,
        },
      });
    }
    return stock;
  }

  async franchiseAudit(): Promise<void> {
    const outlets = [...this.byOutlet.keys()];
    await recordFranchiseAudit(this.tx, {
      franchiseId: this.w.franchiseId,
      actorUserId: this.w.userId,
      action: `franchise.brand_items_${this.w.action}`,
      targetType: 'brand_catalog',
      targetId: this.w.brandCatalogId,
      businessId: outlets.length === 1 ? outlets[0] : null,
      details: {
        created: this.w.planned.decision.copies.map((c) => c.item.id),
        links: this.w.links.length,
        outlets,
      },
    });
  }
}

/** Who acts: an HQ route's franchise and the signed-in user. */
export interface Caller {
  franchiseId: string;
  userId: string;
}

interface PlanSource {
  scope: HqScope;
  brand: BrandCatalogInfo | null;
  currency: string;
}

interface ApplyContext extends Caller {
  brandCatalogId: string;
  planned: Planned;
  links: readonly PlannedLinkWithRecipes[];
  ctx: AuditContext;
  flags: Map<string, InventoryFlags>;
  action: 'shared' | 'matched';
  /** Match: the links left for the next call. */
  rest?: readonly PlannedLinkWithRecipes[];
}

/** The preview's fingerprint an apply sends back (review H4). */
interface Accepted {
  planHash: string;
}

function assertSamePlan(now: string, previewed: string): void {
  if (now === previewed) return;
  throw new ConflictException({
    code: 'CATALOG_SHARE_PLAN_CHANGED',
    message:
      'Something changed since you checked (a price, a policy, an item). Look at the changes again and confirm.',
    details: { planHash: now },
  });
}

interface ApplyOutcome {
  view: ShareView;
  revisions: Map<string, number>;
  stock: Map<string, StockChanges>;
}

const nowIso = () => new Date().toISOString();

function refuseOn(blockers: readonly ShareBlocker[]): void {
  if (!blockers.length) return;
  throw new ConflictException({
    code: 'CATALOG_SHARE_REFUSED',
    message: blockers[0].message,
    details: { blockers },
  });
}

function groupLinks(
  links: readonly PlannedLinkWithRecipes[],
): Map<string, PlannedLinkWithRecipes[]> {
  const out = new Map<string, PlannedLinkWithRecipes[]>();
  for (const l of [...links].sort((a, b) =>
    a.businessId < b.businessId ? -1 : a.businessId > b.businessId ? 1 : 0,
  )) {
    const list = out.get(l.businessId) ?? [];
    list.push(l);
    out.set(l.businessId, list);
  }
  return out;
}

/** The CAT-3 draft with `ids` gone (archived) and out of quick groups. */
function archiveItems(
  draft: {
    items: Array<{ id: string }>;
    groups?: Array<{ itemIds?: string[]; updatedAt: string }>;
  },
  ids: ReadonlySet<string>,
): number {
  const before = draft.items.length;
  draft.items = draft.items.filter((i) => !ids.has(i.id));
  if (before - draft.items.length !== ids.size) {
    throw new ConflictException({
      code: 'CATALOG_SHARE_REFUSED',
      message: 'These items changed meanwhile. Check again and retry.',
      details: { blockers: [] },
    });
  }
  const now = nowIso();
  for (const g of draft.groups ?? []) {
    if (g.itemIds?.some((id) => ids.has(id))) {
      g.itemIds = g.itemIds.filter((id) => !ids.has(id));
      g.updatedAt = now;
    }
  }
  return ids.size;
}
