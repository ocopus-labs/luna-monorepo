import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { v4 as uuidv4 } from 'uuid';
import { catalogScopesForSections } from '@ocopus/domain';
import { AuditLogService } from 'src/lib/common';
import { emitCatalogChanged } from 'src/lib/events/catalog.events';
import {
  BrandCatalogRepository,
  CatalogReader,
  CatalogRepository,
  isBrandOwner,
  type CatalogMutation,
  type CatalogWriteOwner,
  type CodeLookup,
  type ExpectedVersion,
} from 'src/modules/catalog';
import { PrismaService } from 'src/modules/prisma';
import { auditBrandMembers } from './menu-brand-audit';
import type { SetItemVariantsDto, UpdateVariantDto } from './dto';
import type { MenuItem } from './interfaces';
import {
  withoutVariant,
  withVariantPatched,
  withVariantSet,
} from './menu-variants';

type AuditContext = { ipAddress?: string; userAgent?: string };

/**
 * CAT-9: an outlet's item variants (foundations plan §3.8 "CAT-9"). Every
 * write is one catalog write through `CatalogRepository` (the head-row lock,
 * row versions, codes in `catalog_codes`, the revision bump, the change feed
 * and the price book of the new revision, which carries the variants), then
 * `catalog:changed` after commit, like every `MenuService` write. The rules
 * of a variant set are `menu-variants.ts`.
 *
 * RX-39: the same writes on a **brand** item, with the unforgeable brand
 * owner (`brandOwner(franchiseId)`, built only by the franchise HQ service
 * after its access + coverage checks): one `BrandCatalogRepository.
 * writeBrand` (the brand row locked, `f:` codes, the policy re-applied to
 * the outlets' overrides, every member outlet bumped with the price book of
 * its effective menu; a code a member's own item or variant carries
 * refuses it), `catalog:changed` per member and a tenant audit row on each
 * member after commit. The business routes only ever pass a business id,
 * so an outlet can't write a brand variant (its own draft has no brand
 * item: 404); it overrides it instead.
 */
@Injectable()
export class MenuVariantService {
  constructor(
    private readonly catalog: CatalogRepository,
    private readonly reader: CatalogReader,
    private readonly auditLogService: AuditLogService,
    private readonly eventEmitter: EventEmitter2,
    // RX-39: brand writes and their member audit rows. Optional only so
    // hand-built specs can omit them.
    @Optional() private readonly brand?: BrandCatalogRepository,
    @Optional() private readonly prisma?: PrismaService,
  ) {}

  private async write(
    target: CatalogWriteOwner,
    mutate: CatalogMutation<void>,
    expect: ExpectedVersion[] = [],
    /** The one item the edit touches (a narrowed outlet write). */
    itemId?: string,
  ) {
    if (isBrandOwner(target)) {
      if (!this.brand) throw new Error('brand variant writes are not wired');
      const out = await this.brand.writeBrand(target.franchiseId, mutate, {
        expect,
      });
      if (out.written) {
        const scopes = catalogScopesForSections(['items']);
        for (const m of out.members) {
          emitCatalogChanged(
            this.eventEmitter,
            m.businessId,
            m.revision,
            scopes,
          );
        }
      }
      return out;
    }
    const businessId = target;
    const out = await this.catalog.write(businessId, mutate, {
      expect,
      ...(itemId !== undefined && { scope: { items: [itemId] } }),
    });
    if (out.written) {
      emitCatalogChanged(
        this.eventEmitter,
        businessId,
        out.revision,
        catalogScopesForSections(['items']),
      );
    }
    return out;
  }

  private async audit(
    target: CatalogWriteOwner,
    userId: string,
    action: string,
    itemId: string,
    details: Record<string, unknown>,
    context?: AuditContext,
  ): Promise<void> {
    if (!isBrandOwner(target)) {
      await this.auditLogService.create(
        target,
        userId,
        action,
        'menu_item',
        itemId,
        details,
        context,
      );
      return;
    }
    if (!this.prisma) throw new Error('brand variant audit is not wired');
    await auditBrandMembers(
      this.prisma,
      target.franchiseId,
      userId,
      action,
      'menu_item',
      itemId,
      details,
      context,
    );
  }

  /** Edit one item of the draft; 404 when it isn't there. */
  private static edit(
    itemId: string,
    change: (item: MenuItem, items: readonly MenuItem[]) => MenuItem,
  ): CatalogMutation<void> {
    return (draft) => {
      const index = draft.items.findIndex((i) => i.id === itemId);
      if (index === -1) {
        throw new NotFoundException(`Menu item with ID ${itemId} not found`);
      }
      draft.items[index] = {
        ...change(draft.items[index], draft.items),
        updatedAt: new Date().toISOString(),
      };
    };
  }

  private static find(items: readonly MenuItem[], itemId: string): MenuItem {
    const item = items.find((i) => i.id === itemId);
    if (!item)
      throw new NotFoundException(`Menu item with ID ${itemId} not found`);
    return item;
  }

  /**
   * Replace an item's variant set (axes + variants). `expectedVersion`
   * checks the item, each variant's `expectedVersion` its own row (409
   * `CATALOG_VERSION_CONFLICT`); a code clash with any item or variant is a
   * 409.
   */
  async setItemVariants(
    target: CatalogWriteOwner,
    itemId: string,
    dto: SetItemVariantsDto,
    userId: string,
    context?: AuditContext,
  ): Promise<MenuItem> {
    const expect: ExpectedVersion[] = [
      { kind: 'item', id: itemId, version: dto.expectedVersion },
      ...dto.variants
        .filter((v) => v.id !== undefined && v.expectedVersion !== undefined)
        .map((v): ExpectedVersion => ({
          kind: 'variant',
          id: v.id,
          version: v.expectedVersion,
        })),
    ];
    const { menu } = await this.write(
      target,
      MenuVariantService.edit(itemId, (item, items) =>
        withVariantSet(item, dto, () => uuidv4(), items),
      ),
      expect,
      itemId,
    );
    const item = MenuVariantService.find(menu.items, itemId);
    await this.audit(
      target,
      userId,
      'UPDATE',
      itemId,
      {
        itemId,
        variants: item.variants?.length ?? 0,
        axes: (item.variantAxes ?? []).map((a) => a.key),
      },
      context,
    );
    return item;
  }

  /** Patch one variant (price, MRP, codes, availability, order). */
  async updateVariant(
    target: CatalogWriteOwner,
    itemId: string,
    variantId: string,
    dto: UpdateVariantDto,
    userId: string,
    context?: AuditContext,
  ): Promise<MenuItem> {
    const { menu } = await this.write(
      target,
      MenuVariantService.edit(itemId, (item) =>
        withVariantPatched(item, variantId, dto),
      ),
      [{ kind: 'variant', id: variantId, version: dto.expectedVersion }],
      itemId,
    );
    await this.audit(
      target,
      userId,
      'UPDATE',
      itemId,
      {
        itemId,
        variantId,
        updatedFields: Object.keys(dto).filter((k) => k !== 'expectedVersion'),
      },
      context,
    );
    return MenuVariantService.find(menu.items, itemId);
  }

  /**
   * Remove one variant. Order history keeps its id; its recipe (stock link)
   * stays like an option's. The last one going makes the item plain again.
   */
  async deleteVariant(
    target: CatalogWriteOwner,
    itemId: string,
    variantId: string,
    userId: string,
    context?: AuditContext,
  ): Promise<MenuItem> {
    const { menu } = await this.write(
      target,
      MenuVariantService.edit(itemId, (item) =>
        withoutVariant(item, variantId),
      ),
      [],
      itemId,
    );
    await this.audit(
      target,
      userId,
      'DELETE',
      itemId,
      { itemId, variantId },
      context,
    );
    return MenuVariantService.find(menu.items, itemId);
  }

  /**
   * The unified lookup: an item barcode, a variant barcode or a SKU → the
   * item and (for a variant code) the variant. 404 when nothing live has it.
   */
  async lookupCode(businessId: string, code: string): Promise<CodeLookup> {
    if (typeof code !== 'string' || code.trim() === '') {
      throw new BadRequestException('code must be a single value');
    }
    const found = await this.reader.byCode(businessId, code.trim());
    if (!found) throw new NotFoundException(`Nothing carries the code ${code}`);
    return found;
  }
}
