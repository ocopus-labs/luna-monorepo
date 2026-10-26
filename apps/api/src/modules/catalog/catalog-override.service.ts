import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { catalogScopesForSections } from '@ocopus/domain';
import { emitCatalogChanged } from 'src/lib/events/catalog.events';
import { AuditLogService } from 'src/lib/common/services/audit-log.service';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import { PrismaService } from 'src/modules/prisma';
import { BrandCatalogRepository } from './catalog-brand.repository';
import {
  readOutletBrandItem,
  readOutletBrandView,
  type OutletBrandItemView,
  type OutletBrandView,
} from './catalog-brand-view';
import { overridePriceOf, type OverrideFields } from './catalog-policy';
import type { SetCatalogOverrideDto } from './dto';

export const OVERRIDE_KINDS = ['item', 'option', 'variant'] as const;
export type OverrideKind = (typeof OVERRIDE_KINDS)[number];

type AuditContext = { ipAddress?: string; userAgent?: string };

/**
 * CAT-8a: an outlet's overrides of its brand catalog (price, availability,
 * hidden, sort order; foundations plan §3.2). The route is a business route
 * (MANAGER+ at the outlet, `menu`/`services` feature); the target must be a
 * live brand item/option in the outlet's read scope; the brand policy is
 * checked under the brand row's share lock; the outlet's revision moves in
 * the same transaction and `catalog:changed` goes out after commit.
 *
 * `hq_access` (franchise-plan §2.1, §4): HQ reaches a **franchisee** outlet
 * only when the franchisee opted in to `manager` access. Until F2 maps
 * memberships by it, this route refuses franchise-fallback access to a
 * franchisee outlet whose `hq_access` isn't `manager`.
 */
@Injectable()
export class CatalogOverrideService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly brand: BrandCatalogRepository,
    private readonly eventEmitter: EventEmitter2,
    private readonly audit: AuditLogService,
  ) {}

  private async assertHqMayAct(
    businessId: string,
    member: RequestBusinessUser | undefined,
  ): Promise<void> {
    if (!member?.franchiseAccess) return;
    const b = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { franchiseRelation: true, hqAccess: true },
    });
    if (b?.franchiseRelation === 'franchisee' && b.hqAccess !== 'manager') {
      throw new ForbiddenException({
        code: 'FRANCHISE_ACCESS_DENIED',
        message:
          'This outlet is run by a franchisee and has not given your brand manager access.',
      });
    }
  }

  private emit(businessId: string, revision: number | undefined) {
    if (revision === undefined) return;
    emitCatalogChanged(
      this.eventEmitter,
      businessId,
      revision,
      catalogScopesForSections(['items', 'modifierGroups']),
    );
  }

  /**
   * RX-40: the outlet's brand catalog (policy, brand item ids, hidden brand
   * items) for its menu screens; null when it reads none. Any member who
   * reads the menu may see it (brand prices are on the menu already).
   */
  async view(businessId: string): Promise<OutletBrandView | null> {
    return readOutletBrandView(this.prisma, businessId);
  }

  /** RX-40: one brand item's brand prices, band and this outlet's overrides; 404 otherwise. */
  async item(businessId: string, itemId: string): Promise<OutletBrandItemView> {
    const found = await readOutletBrandItem(this.prisma, businessId, itemId);
    if (!found)
      throw new NotFoundException('No such brand item at this outlet');
    return found;
  }

  async set(
    businessId: string,
    kind: OverrideKind,
    targetId: string,
    dto: SetCatalogOverrideDto,
    member: RequestBusinessUser | undefined,
    userId: string,
    ctx?: AuditContext,
  ): Promise<{ revision: number }> {
    await this.assertHqMayAct(businessId, member);
    const fields: OverrideFields = {
      ...(dto.price !== undefined && { price: overridePriceOf(dto.price) }),
      ...(dto.isAvailable !== undefined && { isAvailable: dto.isAvailable }),
      ...(dto.hidden !== undefined && { hidden: dto.hidden ?? false }),
      ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
    };
    const { revision } = await this.brand.writeOutletOverride(
      businessId,
      kind,
      targetId,
      fields,
      userId,
    );
    this.emit(businessId, revision);
    await this.audit.create(
      businessId,
      userId,
      'UPDATE',
      kind === 'option' ? 'modifier_group' : 'menu_item',
      targetId,
      { override: kind, targetId, fields: Object.keys(fields) },
      ctx,
    );
    return { revision };
  }

  async remove(
    businessId: string,
    kind: OverrideKind,
    targetId: string,
    member: RequestBusinessUser | undefined,
    userId: string,
    ctx?: AuditContext,
  ): Promise<{ revision: number | null }> {
    await this.assertHqMayAct(businessId, member);
    const { revision } = await this.brand.deleteOutletOverride(
      businessId,
      kind,
      targetId,
    );
    this.emit(businessId, revision);
    if (revision !== undefined) {
      await this.audit.create(
        businessId,
        userId,
        'DELETE',
        kind === 'option' ? 'modifier_group' : 'menu_item',
        targetId,
        { override: kind, targetId },
        ctx,
      );
    }
    return { revision: revision ?? null };
  }
}
