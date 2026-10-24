import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { catalogScopesForSections } from '@ocopus/domain';
import { emitCatalogChanged } from 'src/lib/events/catalog.events';
import {
  brandOwner,
  BrandCatalogRepository,
  type BrandCatalogInfo,
  type BrandWriteOwner,
} from 'src/modules/catalog';
import {
  MenuService,
  type CreateCategoryDto,
  type CreateGroupDto,
  type CreateMenuItemDto,
  type CreateModifierGroupDto,
  type UpdateCategoryDto,
  type UpdateGroupDto,
  type UpdateMenuItemDto,
  type UpdateModifierGroupDto,
  type MenuResponse,
} from 'src/modules/menu';
import { FRANCHISE_ROLES, FranchiseService } from './franchise.service';
import type { UpdateBrandPolicyDto } from './dto';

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
 * Plan gate: franchise-plan F4 (`franchiseCoverage`, Enterprise per outlet)
 * isn't built yet; creating a franchise is the only plan-gated step today
 * (`checkMultiLocationAccess`). When F4 lands, its check goes in `owner()`.
 */
@Injectable()
export class BrandCatalogService {
  constructor(
    private readonly franchises: FranchiseService,
    private readonly brand: BrandCatalogRepository,
    private readonly menu: MenuService,
    private readonly eventEmitter: EventEmitter2,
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
    return brandOwner(franchiseId);
  }

  async get(
    franchiseId: string,
    userId: string,
  ): Promise<{ catalog: BrandCatalogInfo; menu: MenuResponse }> {
    await this.franchises.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.MEMBER,
    );
    return this.brand.readBrandCatalog(franchiseId);
  }

  async create(
    franchiseId: string,
    currency: string,
    userId: string,
  ): Promise<BrandCatalogInfo> {
    await this.owner(franchiseId, userId);
    return this.brand.createBrandCatalog(franchiseId, currency);
  }

  async setPolicy(
    franchiseId: string,
    dto: UpdateBrandPolicyDto,
    userId: string,
  ): Promise<{ catalog: BrandCatalogInfo; outletsUpdated: number }> {
    await this.owner(franchiseId, userId);
    const { catalog, members } = await this.brand.setBrandPolicy(
      franchiseId,
      dto,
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
    const o = await this.owner(franchiseId, userId);
    return this.menu.createCategory(o, dto, userId, ctx);
  }

  async updateCategory(
    franchiseId: string,
    categoryId: string,
    dto: UpdateCategoryDto,
    userId: string,
    ctx?: AuditContext,
  ) {
    const o = await this.owner(franchiseId, userId);
    return this.menu.updateCategory(o, categoryId, dto, userId, ctx);
  }

  async deleteCategory(
    franchiseId: string,
    categoryId: string,
    userId: string,
    ctx?: AuditContext,
  ) {
    const o = await this.owner(franchiseId, userId);
    return this.menu.deleteCategory(o, categoryId, userId, ctx);
  }

  async reorderCategories(
    franchiseId: string,
    categoryIds: string[],
    userId: string,
  ) {
    const o = await this.owner(franchiseId, userId);
    return this.menu.reorderCategories(o, categoryIds, userId);
  }

  async createItem(
    franchiseId: string,
    dto: CreateMenuItemDto,
    userId: string,
    ctx?: AuditContext,
  ) {
    const o = await this.owner(franchiseId, userId);
    return this.menu.createItem(o, dto, userId, ctx);
  }

  async updateItem(
    franchiseId: string,
    itemId: string,
    dto: UpdateMenuItemDto,
    userId: string,
    ctx?: AuditContext,
  ) {
    const o = await this.owner(franchiseId, userId);
    return this.menu.updateItem(o, itemId, dto, userId, ctx);
  }

  /** Archived for every outlet (never deleted): history keeps its id. */
  async deleteItem(
    franchiseId: string,
    itemId: string,
    userId: string,
    ctx?: AuditContext,
  ) {
    const o = await this.owner(franchiseId, userId);
    return this.menu.deleteItem(o, itemId, userId, ctx);
  }

  async bulkUpdatePrices(
    franchiseId: string,
    updates: { itemId: string; newPrice: number }[],
    userId: string,
  ) {
    const o = await this.owner(franchiseId, userId);
    return this.menu.bulkUpdatePrices(o, userId, updates);
  }

  async createModifierGroup(
    franchiseId: string,
    dto: CreateModifierGroupDto,
    userId: string,
    ctx?: AuditContext,
  ) {
    const o = await this.owner(franchiseId, userId);
    return this.menu.createModifierGroup(o, dto, userId, ctx);
  }

  async updateModifierGroup(
    franchiseId: string,
    groupId: string,
    dto: UpdateModifierGroupDto,
    userId: string,
    ctx?: AuditContext,
  ) {
    const o = await this.owner(franchiseId, userId);
    return this.menu.updateModifierGroup(o, groupId, dto, userId, ctx);
  }

  async deleteModifierGroup(
    franchiseId: string,
    groupId: string,
    userId: string,
    ctx?: AuditContext,
  ) {
    const o = await this.owner(franchiseId, userId);
    return this.menu.deleteModifierGroup(o, groupId, userId, ctx);
  }

  async createGroup(franchiseId: string, dto: CreateGroupDto, userId: string) {
    const o = await this.owner(franchiseId, userId);
    return this.menu.createGroup(o, dto, userId);
  }

  async updateGroup(
    franchiseId: string,
    groupId: string,
    dto: UpdateGroupDto,
    userId: string,
  ) {
    const o = await this.owner(franchiseId, userId);
    return this.menu.updateGroup(o, groupId, dto, userId);
  }

  async deleteGroup(franchiseId: string, groupId: string, userId: string) {
    const o = await this.owner(franchiseId, userId);
    return this.menu.deleteGroup(o, groupId, userId);
  }
}
