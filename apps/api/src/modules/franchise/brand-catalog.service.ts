import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { catalogScopesForSections } from '@ocopus/domain';
import { emitCatalogChanged } from 'src/lib/events/catalog.events';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import {
  brandOwner,
  BrandCatalogRepository,
  CatalogAdoptRepository,
  CatalogRepository,
  catalogWriteError,
  type AdoptPlan,
  type BrandCatalogInfo,
  type BrandWriteOwner,
} from 'src/modules/catalog';
import {
  loadInventoryFlags,
  StockAvailabilityService,
} from 'src/modules/inventory';
import { PrismaService } from 'src/modules/prisma';
import {
  MenuService,
  MenuVariantGenerateService,
  MenuVariantService,
  type CreateCategoryDto,
  type GenerateVariantsDto,
  type SetItemVariantsDto,
  type UpdateVariantDto,
  type CreateGroupDto,
  type CreateMenuItemDto,
  type CreateModifierGroupDto,
  type UpdateCategoryDto,
  type UpdateGroupDto,
  type UpdateMenuItemDto,
  type UpdateModifierGroupDto,
  type MenuResponse,
} from 'src/modules/menu';
import { FRANCHISE_ROLES, recordFranchiseAudit } from 'src/lib/franchise';
import { FranchiseService } from './franchise.service';
import type { AdoptIntoBrandDto, UpdateBrandPolicyDto } from './dto';

/** An adopt locks the brand row, then one outlet (§3.5). */
const ADOPT_TX = { timeout: 30_000, maxWait: 10_000 } as const;
const MAX_OPTION_MAP = 200;

type AuditContext = { ipAddress?: string; userAgent?: string };

/**
 * CAT-8a: the franchise HQ side of the brand catalog (foundations plan
 * §3.2–3.5; replaces franchise-plan F7's copy-and-push).
 *
 * Every method first checks franchise HQ access with
 * `FranchiseService.validateFranchiseAccess` (an active franchise, an active
 * membership; writes need `franchise_owner`, reads any member), and only then
 * builds the brand write owner `{ franchiseId }` from the route's id: the only
 * way a brand row can be written (§3.4). The catalog writes reuse
 * `MenuService`'s CAT-3 mutations with that owner, so a brand edit behaves
 * exactly like an outlet edit (versions, option-id reconciliation, archive on
 * delete) and fans out to every member outlet in its transaction.
 *
 * Plan gate (RX-36, franchise-plan F4): every brand write and adopt needs an
 * covered outlet (`FranchiseService.assertHqWritable`, pricing v4: Growth+
 * for a founder-only brand, Enterprise once it has franchisees; in
 * `owner()` and `adopt`). Reads and the adopt preview stay open.
 */
@Injectable()
export class BrandCatalogService {
  private readonly logger = new Logger(BrandCatalogService.name);

  constructor(
    private readonly franchises: FranchiseService,
    private readonly brand: BrandCatalogRepository,
    private readonly menu: MenuService,
    private readonly eventEmitter: EventEmitter2,
    // CAT-8b adopt. Optional only so hand-built specs can omit them.
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly catalog?: CatalogRepository,
    @Optional() private readonly adopter?: CatalogAdoptRepository,
    @Optional() private readonly availability?: StockAvailabilityService,
    // RX-39: brand variants. Optional only so hand-built specs can omit them.
    @Optional() private readonly variants?: MenuVariantService,
    @Optional() private readonly generator?: MenuVariantGenerateService,
  ) {}

  /** HQ write access, then the brand write owner. */
  private async owner(
    franchiseId: string,
    userId: string,
  ): Promise<BrandWriteOwner> {
    await this.franchises.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.OWNER,
    );
    await this.franchises.assertHqWritable(franchiseId, userId);
    return brandOwner(franchiseId);
  }

  /**
   * RX-34: HQ write access, the write, then its `franchise_audit_logs` row
   * (franchise-plan §4: every franchise mutation is audited). The brand
   * writes run in `MenuService`'s own transactions (which also write their
   * catalog audit), so this row follows the commit; a failure to write it
   * is logged loudly, never turned into a failed (already committed) write.
   */
  private async audited<T>(
    franchiseId: string,
    userId: string,
    action: string,
    targetId: string | undefined,
    write: (o: BrandWriteOwner) => Promise<T>,
    details?: Record<string, unknown>,
  ): Promise<T> {
    const o = await this.owner(franchiseId, userId);
    const out = await write(o);
    if (this.prisma) {
      const id =
        out && typeof out === 'object' && 'id' in out
          ? (out as { id: unknown }).id
          : undefined;
      const created = targetId ?? (typeof id === 'string' ? id : undefined);
      await recordFranchiseAudit(this.prisma, {
        franchiseId,
        actorUserId: userId,
        action,
        targetType: 'brand_catalog',
        targetId: created ?? null,
        details,
      }).catch((e: unknown) =>
        this.logger.error(
          `Franchise audit row ${action} for ${franchiseId} failed: ${(e as Error).message}`,
        ),
      );
    }
    return out;
  }

  /**
   * The brand catalog for HQ. UI-0: a brand that hasn't started one is an
   * explicit `started: false` (200), not a 404 the web had to read as "not
   * started" (and that logged an error on every visit).
   */
  async get(
    franchiseId: string,
    userId: string,
  ): Promise<
    | {
        started: true;
        catalog: BrandCatalogInfo;
        menu: MenuResponse;
        pricesIncludeTax: boolean | null;
      }
    | { started: false; catalog: null; menu: null; pricesIncludeTax: null }
  > {
    await this.franchises.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.MEMBER,
    );
    try {
      const read = await this.brand.readBrandCatalog(franchiseId);
      // CQ-17b: the editor says whether brand prices include GST (one price
      // per item, read the same way by every outlet).
      const pricesIncludeTax =
        await this.franchises.brandCatalogPricesIncludeTax(
          franchiseId,
          read.catalog.currency,
        );
      return { started: true, ...read, pricesIncludeTax };
    } catch (e) {
      if (e instanceof NotFoundException) {
        return {
          started: false,
          catalog: null,
          menu: null,
          pricesIncludeTax: null,
        };
      }
      throw e;
    }
  }

  async create(
    franchiseId: string,
    currency: string,
    userId: string,
  ): Promise<BrandCatalogInfo> {
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_catalog_created',
      undefined,
      () => this.brand.createBrandCatalog(franchiseId, currency),
      { currency },
    );
  }

  async setPolicy(
    franchiseId: string,
    dto: UpdateBrandPolicyDto,
    userId: string,
  ): Promise<{ catalog: BrandCatalogInfo; outletsUpdated: number }> {
    const { catalog, members } = await this.audited(
      franchiseId,
      userId,
      'franchise.brand_policy_changed',
      undefined,
      () => this.brand.setBrandPolicy(franchiseId, dto),
    );
    const scopes = catalogScopesForSections(['items', 'modifierGroups']);
    for (const m of members) {
      emitCatalogChanged(this.eventEmitter, m.businessId, m.revision, scopes);
    }
    return { catalog, outletsUpdated: members.length };
  }

  // ── Catalog rows (CAT-3 mutations, brand owner) ───────────────────────

  async createCategory(
    franchiseId: string,
    dto: CreateCategoryDto,
    userId: string,
    ctx?: AuditContext,
  ) {
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_create_category',
      undefined,
      (o) => this.menu.createCategory(o, dto, userId, ctx),
    );
  }

  async updateCategory(
    franchiseId: string,
    categoryId: string,
    dto: UpdateCategoryDto,
    userId: string,
    ctx?: AuditContext,
  ) {
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_update_category',
      categoryId,
      (o) => this.menu.updateCategory(o, categoryId, dto, userId, ctx),
    );
  }

  async deleteCategory(
    franchiseId: string,
    categoryId: string,
    userId: string,
    ctx?: AuditContext,
  ) {
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_delete_category',
      categoryId,
      (o) => this.menu.deleteCategory(o, categoryId, userId, ctx),
    );
  }

  async reorderCategories(
    franchiseId: string,
    categoryIds: string[],
    userId: string,
  ) {
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_reorder_categories',
      undefined,
      (o) => this.menu.reorderCategories(o, categoryIds, userId),
    );
  }

  async createItem(
    franchiseId: string,
    dto: CreateMenuItemDto,
    userId: string,
    ctx?: AuditContext,
  ) {
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_create_item',
      undefined,
      (o) => this.menu.createItem(o, dto, userId, ctx),
    );
  }

  async updateItem(
    franchiseId: string,
    itemId: string,
    dto: UpdateMenuItemDto,
    userId: string,
    ctx?: AuditContext,
  ) {
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_update_item',
      itemId,
      (o) => this.menu.updateItem(o, itemId, dto, userId, ctx),
    );
  }

  /** Archived for every outlet (never deleted): history keeps its id. */
  async deleteItem(
    franchiseId: string,
    itemId: string,
    userId: string,
    ctx?: AuditContext,
  ) {
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_delete_item',
      itemId,
      (o) => this.menu.deleteItem(o, itemId, userId, ctx),
    );
  }

  async bulkUpdatePrices(
    franchiseId: string,
    updates: { itemId: string; newPrice: number }[],
    userId: string,
  ) {
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_bulk_update_prices',
      undefined,
      (o) => this.menu.bulkUpdatePrices(o, userId, updates),
      { items: updates.map((u) => u.itemId) },
    );
  }

  async createModifierGroup(
    franchiseId: string,
    dto: CreateModifierGroupDto,
    userId: string,
    ctx?: AuditContext,
  ) {
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_create_modifier_group',
      undefined,
      (o) => this.menu.createModifierGroup(o, dto, userId, ctx),
    );
  }

  async updateModifierGroup(
    franchiseId: string,
    groupId: string,
    dto: UpdateModifierGroupDto,
    userId: string,
    ctx?: AuditContext,
  ) {
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_update_modifier_group',
      groupId,
      (o) => this.menu.updateModifierGroup(o, groupId, dto, userId, ctx),
    );
  }

  async deleteModifierGroup(
    franchiseId: string,
    groupId: string,
    userId: string,
    ctx?: AuditContext,
  ) {
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_delete_modifier_group',
      groupId,
      (o) => this.menu.deleteModifierGroup(o, groupId, userId, ctx),
    );
  }

  async createGroup(franchiseId: string, dto: CreateGroupDto, userId: string) {
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_create_group',
      undefined,
      (o) => this.menu.createGroup(o, dto, userId),
    );
  }

  async updateGroup(
    franchiseId: string,
    groupId: string,
    dto: UpdateGroupDto,
    userId: string,
  ) {
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_update_group',
      groupId,
      (o) => this.menu.updateGroup(o, groupId, dto, userId),
    );
  }

  async deleteGroup(franchiseId: string, groupId: string, userId: string) {
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_delete_group',
      groupId,
      (o) => this.menu.deleteGroup(o, groupId, userId),
    );
  }

  // ── RX-39: brand variants (size × colour of a brand item) ─────────────

  private variantWriters() {
    if (!this.variants || !this.generator) {
      throw new Error('brand variant writes are not wired');
    }
    return { variants: this.variants, generator: this.generator };
  }

  /**
   * Replace a brand item's variant set (axes + variants), exactly as at an
   * outlet (`PUT …/menu/items/:itemId/variants`): ids kept, `expectedVersion`
   * per item / variant, codes unique in the brand catalog and against every
   * member outlet's own items and variants (409). Every member outlet is
   * bumped in the same transaction; the outlets' overrides are re-checked
   * against the policy (a brand price change can clear an out-of-band one).
   */
  async setItemVariants(
    franchiseId: string,
    itemId: string,
    dto: SetItemVariantsDto,
    userId: string,
    ctx?: AuditContext,
  ) {
    const { variants } = this.variantWriters();
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_set_variants',
      itemId,
      (o) => variants.setItemVariants(o, itemId, dto, userId, ctx),
      { variants: dto.variants.length },
    );
  }

  async updateVariant(
    franchiseId: string,
    itemId: string,
    variantId: string,
    dto: UpdateVariantDto,
    userId: string,
    ctx?: AuditContext,
  ) {
    const { variants } = this.variantWriters();
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_update_variant',
      itemId,
      (o) => variants.updateVariant(o, itemId, variantId, dto, userId, ctx),
      { variantId },
    );
  }

  /** The variant leaves every outlet's menu; order history keeps its id. */
  async deleteVariant(
    franchiseId: string,
    itemId: string,
    variantId: string,
    userId: string,
    ctx?: AuditContext,
  ) {
    const { variants } = this.variantWriters();
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_delete_variant',
      itemId,
      (o) => variants.deleteVariant(o, itemId, variantId, userId, ctx),
      { variantId },
    );
  }

  /**
   * RX-13's generator on a brand item: every missing size × colour, SKUs
   * from a pattern, internal EAN-13s after the highest any member outlet
   * uses. No stock at HQ: each outlet gets a variant's stock item on its
   * first stock touch (sale, receipt, transfer) or publish.
   */
  async generateVariants(
    franchiseId: string,
    itemId: string,
    dto: GenerateVariantsDto,
    userId: string,
    ctx?: AuditContext,
  ) {
    const { generator } = this.variantWriters();
    return this.audited(
      franchiseId,
      userId,
      'franchise.brand_generate_variants',
      itemId,
      (o) => generator.generateBrand(o, itemId, dto, userId, ctx),
      { axes: dto.axes.map((a) => a.key), barcode: dto.barcode },
    );
  }

  // ── CAT-8b: adopt an outlet's own item into a brand item ──────────────

  /**
   * HQ (franchise owner) may act on this outlet's own catalog: a member of
   * the franchise (else the plan answers 404), and, when a franchisee runs
   * it, only if it gave the brand `manager` access (as for overrides).
   */
  private async adoptInput(
    franchiseId: string,
    dto: AdoptIntoBrandDto,
    userId: string,
  ) {
    await this.franchises.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.OWNER,
    );
    const optionMap = dto.optionMap ?? undefined;
    if (optionMap !== undefined) {
      const entries = Object.entries(optionMap);
      const bad = entries.some(
        ([k, v]) =>
          typeof v !== 'string' || !k || !v || k.length > 128 || v.length > 128,
      );
      if (entries.length > MAX_OPTION_MAP || bad) {
        throw new BadRequestException(
          'optionMap must map option ids to option ids (strings)',
        );
      }
    }
    const { prisma } = this.wired();
    const b = await prisma.business.findFirst({
      where: { id: dto.businessId, franchiseId },
      select: { franchiseRelation: true, hqAccess: true },
    });
    // Not a member (or another tenant's business): 404 before any lock or
    // write touches its rows (the plan re-checks under the locks).
    if (!b) throw new NotFoundException('Business not found in this franchise');
    if (b.franchiseRelation === 'franchisee' && b.hqAccess !== 'manager') {
      throw new ForbiddenException({
        code: 'FRANCHISE_ACCESS_DENIED',
        message:
          'This outlet is run by a franchisee and has not given your brand manager access.',
      });
    }
    return {
      businessId: dto.businessId,
      franchiseId,
      localItemId: dto.localItemId,
      brandItemId: dto.brandItemId,
      optionMap,
      userId,
    };
  }

  private wired() {
    if (!this.prisma || !this.catalog || !this.adopter || !this.availability) {
      throw new Error('brand adopt is not wired');
    }
    return {
      prisma: this.prisma,
      catalog: this.catalog,
      adopter: this.adopter,
      availability: this.availability,
    };
  }

  /**
   * The dry run: what adopting the outlet's item into the brand item would
   * change (recipes moved, favorites, quick groups, stock states, revision)
   * and what refuses it. Reads only, in a read-only transaction.
   */
  async previewAdopt(
    franchiseId: string,
    dto: AdoptIntoBrandDto,
    userId: string,
  ): Promise<{ ok: boolean; plan: AdoptPlan }> {
    const input = await this.adoptInput(franchiseId, dto, userId);
    const { prisma, adopter } = this.wired();
    const plan = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      return adopter.plan(tx, input);
    }, ADOPT_TX);
    return { ok: plan.blockers.length === 0, plan };
  }

  /**
   * Adopt, one transaction: the brand catalog row locked, then the outlet's
   * head; the item archived, recipes and favorites moved, the alias written,
   * the revision bumped (price book, change feed), the stock states of both
   * ids recomputed and an outlet audit row written. `catalog:changed` and
   * the stock-state event go out after commit.
   */
  async adopt(
    franchiseId: string,
    dto: AdoptIntoBrandDto,
    userId: string,
    ctx?: AuditContext,
  ): Promise<{ plan: AdoptPlan; revision: number }> {
    const input = await this.adoptInput(franchiseId, dto, userId);
    await this.franchises.assertHqWritable(franchiseId, userId);
    const { prisma, catalog, adopter, availability } = this.wired();
    const flags = await loadInventoryFlags(prisma, input.businessId);
    const out = await prisma
      .$transaction(async (tx) => {
        await catalog.lockBrandCatalogsInTx(tx, [franchiseId]);
        const done = await adopter.apply(tx, input);
        const stock = await availability.recompute(
          tx,
          input.businessId,
          { menuItemIds: done.plan.stockStateItemIds },
          flags.settings.lowPortionThreshold,
        );
        await tx.auditLog.create({
          data: {
            businessId: input.businessId,
            userId,
            action: 'catalog.adopted',
            resource: 'menu_item',
            resourceId: input.localItemId,
            details: {
              franchiseId,
              localItemId: input.localItemId,
              brandItemId: input.brandItemId,
              recipesMoved: done.plan.recipes.length,
              favoritesMoved: done.plan.favorites.moved,
              revision: done.revision,
            } as object,
            ipAddress: ctx?.ipAddress,
            userAgent: ctx?.userAgent,
          },
        });
        await recordFranchiseAudit(tx, {
          franchiseId,
          actorUserId: userId,
          action: 'franchise.brand_item_adopted',
          targetType: 'brand_catalog',
          targetId: input.brandItemId,
          businessId: input.businessId,
          details: { localItemId: input.localItemId },
        });
        return { ...done, stock };
      }, ADOPT_TX)
      .catch((e: unknown) => {
        throw catalogWriteError(e);
      });
    emitCatalogChanged(
      this.eventEmitter,
      input.businessId,
      out.revision,
      catalogScopesForSections(['items', 'groups']),
    );
    if (flags.enabled) {
      emitCatalogStockState(this.eventEmitter, input.businessId, out.stock);
    }
    return { plan: out.plan, revision: out.revision };
  }
}
