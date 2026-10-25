import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { v4 as uuidv4 } from 'uuid';
import { catalogScopesForSections } from '@ocopus/domain';
import { AuditLogService } from 'src/lib/common';
import { emitCatalogChanged } from 'src/lib/events/catalog.events';
import {
  CatalogReader,
  CatalogRepository,
  type CatalogMutation,
  type CodeLookup,
  type ExpectedVersion,
} from 'src/modules/catalog';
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
 * of a variant set are `menu-variants.ts`. Brand (HQ) variants are not
 * wired yet: these routes write the business's own catalog only.
 */
@Injectable()
export class MenuVariantService {
  constructor(
    private readonly catalog: CatalogRepository,
    private readonly reader: CatalogReader,
    private readonly auditLogService: AuditLogService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  private async write(
    businessId: string,
    mutate: CatalogMutation<void>,
    expect: ExpectedVersion[] = [],
  ) {
    const out = await this.catalog.write(businessId, mutate, { expect });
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
    businessId: string,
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
      businessId,
      MenuVariantService.edit(itemId, (item, items) =>
        withVariantSet(item, dto, () => uuidv4(), items),
      ),
      expect,
    );
    const item = MenuVariantService.find(menu.items, itemId);
    await this.auditLogService.create(
      businessId,
      userId,
      'UPDATE',
      'menu_item',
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
    businessId: string,
    itemId: string,
    variantId: string,
    dto: UpdateVariantDto,
    userId: string,
    context?: AuditContext,
  ): Promise<MenuItem> {
    const { menu } = await this.write(
      businessId,
      MenuVariantService.edit(itemId, (item) =>
        withVariantPatched(item, variantId, dto),
      ),
      [{ kind: 'variant', id: variantId, version: dto.expectedVersion }],
    );
    await this.auditLogService.create(
      businessId,
      userId,
      'UPDATE',
      'menu_item',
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
    businessId: string,
    itemId: string,
    variantId: string,
    userId: string,
    context?: AuditContext,
  ): Promise<MenuItem> {
    const { menu } = await this.write(
      businessId,
      MenuVariantService.edit(itemId, (item) =>
        withoutVariant(item, variantId),
      ),
    );
    await this.auditLogService.create(
      businessId,
      userId,
      'DELETE',
      'menu_item',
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
