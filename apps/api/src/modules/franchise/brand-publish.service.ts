import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { BUSINESS_TYPE_VERTICALS, CATALOG_CHANGE_SCOPES } from '@ocopus/domain';
import { emitCatalogChanged } from 'src/lib/events/catalog.events';
import { emitCatalogStockState } from 'src/lib/events/inventory.events';
import {
  FRANCHISE_ROLES,
  hqScope,
  recordFranchiseAudit,
  type HqOutlet,
} from 'src/lib/franchise';
import { TenantContext } from 'src/lib/tenant';
import { Prisma } from '@prisma/client';
import { withCatalogScope } from 'src/modules/catalog';
import { BrandCatalogRepository, CatalogRepository } from 'src/modules/catalog';
import {
  ensureBrandVariantStockInTx,
  inventoryFlagsOf,
  StockAvailabilityService,
} from 'src/modules/inventory';
import { PrismaService } from 'src/modules/prisma';
import { FranchiseService } from './franchise.service';

/** One outlet's publish: its brand row lock, then its head (§3.5). */
const PUBLISH_TX = { timeout: 60_000, maxWait: 10_000 } as const;
/** Outlets one request may name (the web publishes one at a time). */
export const MAX_PUBLISH_OUTLETS = 200;

/** Why an outlet is left out of a publish. */
export type PublishSkipReason =
  /** Not on Enterprise, or read only after its plan ended (RX-36). */
  | 'not_covered'
  /** Its currency isn't the brand catalog's: it reads none of it (LOC-1). */
  | 'other_currency'
  /** Paused or closing. */
  | 'inactive'
  /** It left the brand (or changed currency) while the publish ran. */
  | 'not_in_brand';

/** Why a published outlet got no stock set up for brand sizes. */
export type PublishStockNote =
  | 'not_retail'
  | 'inventory_off'
  /** A franchisee that gave HQ console access only: its stock is its own. */
  | 'console_access';

export interface PublishOutlet {
  businessId: string;
  name: string;
  status: 'ready' | 'published' | 'skipped';
  reason: PublishSkipReason | null;
  /** The outlet's catalog revision after publishing; null otherwise. */
  revision: number | null;
  /** Brand variants given their own stock item here by this publish. */
  stockLinked: number;
  stockNote: PublishStockNote | null;
}

const RETAIL_TYPES = new Set(
  Object.entries(BUSINESS_TYPE_VERTICALS)
    .filter(([, v]) => v === 'retail')
    .map(([t]) => t),
);

/**
 * RX-40 (franchise-plan F8 "publish with per-outlet progress"). Brand rows
 * are shared (CAT-8a), so every member already reads an HQ edit; publishing
 * makes each outlet *ready* for it and says so per outlet:
 *
 * - its catalog revision moves (change feed + price book), so every device
 *   refetches now rather than on its next poll;
 * - at a retail outlet with Inventory on, every brand variant without a stock
 *   link gets its own stock item (0 pcs, gating availability) and 1 pc
 *   recipe (`ensureBrandVariantStockInTx`, RX-39's lazy link run up front),
 *   and the auto-86 state of those items is recomputed;
 * - one tenant audit row per outlet and one franchise audit row per call.
 *
 * Skipped with a reason: outlets not covered (pricing v4: Enterprise, or Growth+ for a founder's
 * outlet; or in grace,
 * read only), in another currency, or not active. A franchisee that gave
 * HQ only console access gets the revision bump but no stock rows: HQ never
 * writes into its inventory.
 *
 * Each outlet is its own transaction (brand row locked, then its head, the
 * §3.5 order), inside that outlet's tenant scope, so one outlet's failure
 * never rolls another back. Idempotent: a second publish links nothing new.
 * Owners only, behind the RX-36 write gate; outlets come only from the
 * caller's `hqScope` (ids in the body are intersected, never trusted).
 */
@Injectable()
export class BrandPublishService {
  private readonly logger = new Logger(BrandPublishService.name);

  constructor(
    private readonly franchises: FranchiseService,
    private readonly prisma: PrismaService,
    private readonly brand: BrandCatalogRepository,
    private readonly catalog: CatalogRepository,
    private readonly availability: StockAvailabilityService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  private async brandCatalog(
    franchiseId: string,
  ): Promise<{ id: string; currency: string }> {
    const found = await this.brand.findBrandCatalog(franchiseId);
    if (!found) {
      throw new NotFoundException(
        'This brand has no menu yet. Create the brand menu first.',
      );
    }
    return { id: found.id, currency: found.currency };
  }

  private skipReason(o: HqOutlet, currency: string): PublishSkipReason | null {
    if (o.status !== 'active') return 'inactive';
    if (o.coverage !== 'covered') return 'not_covered';
    if (o.currency !== currency) return 'other_currency';
    return null;
  }

  /** Every outlet in the caller's scope and whether a publish would reach it. */
  async preview(
    franchiseId: string,
    userId: string,
  ): Promise<{ outlets: PublishOutlet[] }> {
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      roles: FRANCHISE_ROLES.MEMBER,
    });
    const { currency } = await this.brandCatalog(franchiseId);
    return {
      outlets: scope.outlets.map((o) => {
        const reason = this.skipReason(o, currency);
        return {
          businessId: o.businessId,
          name: o.name,
          status: reason ? 'skipped' : 'ready',
          reason,
          revision: null,
          stockLinked: 0,
          stockNote: null,
        };
      }),
    };
  }

  async publish(
    franchiseId: string,
    userId: string,
    businessIds?: readonly string[],
  ): Promise<{ outlets: PublishOutlet[] }> {
    await this.franchises.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.OWNER,
    );
    await this.franchises.assertHqWritable(franchiseId, userId);
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      roles: FRANCHISE_ROLES.OWNER,
      ...(businessIds?.length ? { businessIds } : {}),
    });
    const { id: brandId, currency } = await this.brandCatalog(franchiseId);

    const out: PublishOutlet[] = [];
    for (const o of scope.outlets) {
      const reason = this.skipReason(o, currency);
      if (reason) {
        out.push({
          businessId: o.businessId,
          name: o.name,
          status: 'skipped',
          reason,
          revision: null,
          stockLinked: 0,
          stockNote: null,
        });
        continue;
      }
      out.push(
        await this.publishOutlet(franchiseId, brandId, currency, o, userId),
      );
    }

    // The web publishes one outlet per request (its progress list): that
    // row names its outlet (`businessId`, so HQ Activity shows the name and
    // an area manager sees it for its outlets) and says how it went
    // (QA HQ-4). A many-outlet publish keeps the lists only.
    const single = out.length === 1 ? out[0] : null;
    await recordFranchiseAudit(this.prisma, {
      franchiseId,
      actorUserId: userId,
      action: 'franchise.brand_published',
      targetType: 'brand_catalog',
      targetId: brandId,
      businessId: single?.businessId ?? null,
      details: {
        ...(single && {
          status: single.status,
          ...(single.reason && { reason: single.reason }),
        }),
        published: out
          .filter((r) => r.status === 'published')
          .map((r) => r.businessId),
        skipped: out
          .filter((r) => r.status === 'skipped')
          .map((r) => ({ businessId: r.businessId, reason: r.reason })),
      },
    }).catch((e: unknown) =>
      this.logger.error(
        `Franchise audit row franchise.brand_published for ${franchiseId} failed: ${(e as Error).message}`,
      ),
    );
    return { outlets: out };
  }

  /** One outlet, one transaction, in its own tenant scope. */
  private async publishOutlet(
    franchiseId: string,
    brandCatalogId: string,
    currency: string,
    o: HqOutlet,
    userId: string,
  ): Promise<PublishOutlet> {
    const businessId = o.businessId;
    // This outlet's own tenant scope, keeping the rest of the caller's
    // context (a support session's `impersonatorId` reaches the audit row).
    const store = {
      ...TenantContext.get(),
      businessId,
      crossTenant: false,
    };
    return TenantContext.run(store, async () => {
      const biz = await this.prisma.business.findUnique({
        where: { id: businessId },
        select: { type: true, enabledFeatures: true, settings: true },
      });
      const flags = inventoryFlagsOf(biz);
      const stockNote: PublishStockNote | null =
        o.relation === 'franchisee' && o.hqAccess !== 'manager'
          ? 'console_access'
          : !RETAIL_TYPES.has(biz?.type ?? '')
            ? 'not_retail'
            : !flags.enabled
              ? 'inventory_off'
              : null;

      const done = await this.prisma.$transaction(async (tx) => {
        await this.catalog.lockBrandCatalogsInTx(tx, [franchiseId]);
        // Still a member in the brand's currency, under the brand lock (the
        // scope was read before it): an outlet that just left is skipped.
        const [member] = await tx.$queryRaw<Array<{ ok: number }>>`
          SELECT 1 AS ok FROM businesses
           WHERE id = ${businessId} AND franchise_id = ${franchiseId}
             AND currency = ${currency} AND status = 'active'`;
        if (!member) return null;
        const revision = await this.catalog.bumpRevisionInTx(tx, businessId);
        let linked = 0;
        let stock: Awaited<ReturnType<StockAvailabilityService['recompute']>> =
          [];
        if (stockNote === null) {
          const refs = await tx.$queryRaw<
            Array<{ itemId: string; variantId: string }>
          >(
            withCatalogScope(
              businessId,
              Prisma.sql`SELECT v.item_id AS "itemId", v.id AS "variantId"
                FROM catalog_variants v
                JOIN catalog_scope s ON s.id = v.catalog_id
                JOIN catalog_items i ON i.catalog_id = v.catalog_id AND i.id = v.item_id
                                    AND i.archived_at IS NULL
               WHERE v.catalog_id = ${brandCatalogId}`,
            ),
          );
          const made = await ensureBrandVariantStockInTx(
            tx,
            businessId,
            refs,
            userId,
          );
          linked = made.linked;
          if (made.linked) {
            stock = await this.availability.recompute(
              tx,
              businessId,
              { menuItemIds: made.menuItemIds },
              flags.settings.lowPortionThreshold,
            );
          }
        }
        await tx.auditLog.create({
          data: {
            businessId,
            userId,
            action: 'catalog.brand_published',
            resource: 'menu',
            resourceId: businessId,
            details: { franchiseId, revision, stockLinked: linked } as object,
          },
        });
        return { revision, linked, stock };
      }, PUBLISH_TX);
      if (!done) {
        return {
          businessId,
          name: o.name,
          status: 'skipped' as const,
          reason: 'not_in_brand' as const,
          revision: null,
          stockLinked: 0,
          stockNote: null,
        };
      }

      emitCatalogChanged(
        this.eventEmitter,
        businessId,
        done.revision,
        CATALOG_CHANGE_SCOPES,
      );
      if (flags.enabled) {
        emitCatalogStockState(this.eventEmitter, businessId, done.stock);
      }
      return {
        businessId,
        name: o.name,
        status: 'published' as const,
        reason: null,
        revision: done.revision,
        stockLinked: done.linked,
        stockNote,
      };
    });
  }
}
