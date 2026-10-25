import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { isWarehouse } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { TtlMemo } from '../../cache/ttl-memo';

/**
 * Guest routes keyed by a business slug: the guest page, its menu and dish
 * pages, QR and pickup ordering, bookings, reviews, delivery checks,
 * service calls and the public order board (`display/:slug/queue`, optional
 * auth: a signed-in member gets the 404 too, a warehouse has no board). The
 * privacy notice (`public/business/:slug/privacy`) is not
 * a guest page and stays answerable for every business.
 */
const GUEST_SLUG_ROUTE =
  /^(?:\/api\/v1)?\/(?:public\/business|public\/order|order-online|display)\/:slug(?:\/|$)/;
const PRIVACY_ROUTE = /\/:slug\/privacy$/;

export function isGuestSlugRoute(path: string): boolean {
  return GUEST_SLUG_ROUTE.test(path) && !PRIVACY_ROUTE.test(path);
}

/** A business kind does not change, so one answer is good for a while. */
const KIND_TTL_MS = 5 * 60_000;
/** An unknown slug is re-read sooner: the business may be created meanwhile. */
const UNKNOWN_TTL_MS = 30_000;

type KindLookup = Pick<PrismaService, 'business'>;

/**
 * RX-08: a warehouse has no guest pages. Every slug-keyed guest route for a
 * warehouse answers 404 `BUSINESS_NOT_FOUND`, the same body as a slug that
 * doesn't exist, so a guest learns nothing about it. Registered globally
 * after the access guards; it only reads for the guest routes above, and the
 * kind per slug is memoised in-process (the slug is the tenant key; the
 * value is one boolean, harmless to serve for its lifetime because the kind
 * never changes). Token- and code-keyed guest routes (`public/qr/:code`,
 * order/booking tracking tokens) are not covered here: they need a QR code,
 * order or booking first, which a warehouse's feature set and the store-only
 * route refusal never let it create.
 */
@Injectable()
export class GuestStoreGuard implements CanActivate {
  private readonly warehouses = new TtlMemo<boolean>(5_000);

  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const request = context.switchToHttp().getRequest();
    const path: unknown = request.route?.path;
    const slug: unknown = request.params?.slug;
    if (typeof path !== 'string' || typeof slug !== 'string' || !slug) {
      return true;
    }
    if (!isGuestSlugRoute(path)) return true;
    if (await isWarehouseSlug(this.prisma, this.warehouses, slug)) {
      throw new NotFoundException({
        code: 'BUSINESS_NOT_FOUND',
        message: 'Business not found.',
      });
    }
    return true;
  }
}

/** Whether `slug` names a warehouse (memoised; an unknown slug is not one). */
export async function isWarehouseSlug(
  prisma: KindLookup,
  memo: TtlMemo<boolean>,
  slug: string,
  now: () => number = Date.now,
): Promise<boolean> {
  let found = true;
  return memo.remember(
    slug,
    async () => {
      const row = await prisma.business.findUnique({
        where: { slug },
        select: { businessKind: true },
      });
      found = !!row;
      return isWarehouse(row?.businessKind);
    },
    () => now() + (found ? KIND_TTL_MS : UNKNOWN_TTL_MS),
  );
}
