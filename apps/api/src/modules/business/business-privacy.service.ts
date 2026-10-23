import {
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { loadGuestFeatureState, storefrontPlanOf } from 'src/lib/billing';
import { GUEST_NOTICE_VERSION, privacySettingsOf } from '@ocopus/domain';
import { PrismaService } from '../prisma/prisma.service';
import { assertBusinessPubliclyUsable } from 'src/lib/common/utils/access-cache.util';
import type { GuestPrivacyResponseDto } from './dto/guest-privacy.dto';
import { themeOnlyStorefront } from 'src/lib/storefront';

const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : null;

/**
 * The per-restaurant guest notice (compliance PR-5). The restaurant is the
 * fiduciary for its guests and Luna its processor; this page tells a guest
 * what the restaurant collects through the service and whom to ask.
 */
@Injectable()
export class BusinessPrivacyService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(CACHE_MANAGER) private readonly cache?: Cache,
  ) {}

  async guestNotice(slug: string): Promise<GuestPrivacyResponseDto> {
    const r = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        address: true,
        settings: true,
        enabledFeatures: true,
      },
    });
    assertBusinessPubliclyUsable(r?.status);
    if (!r) throw new NotFoundException('Business not found');
    const b = r;
    // Pricing v3 §3.5: the theme only with `guest-page-themes`.
    const plan = storefrontPlanOf(
      await loadGuestFeatureState(this.cache, this.prisma, b.id),
    );
    const address = (b.address ?? {}) as Record<string, unknown>;
    const locality =
      [str(address.city), str(address.state)].filter(Boolean).join(', ') ||
      null;
    const settings = (b.settings ?? {}) as Record<string, unknown>;
    const privacy = privacySettingsOf(settings);
    const ordering = (settings.ordering ?? {}) as Record<string, unknown>;
    const online = (ordering.onlineOrdering ?? {}) as Record<string, unknown>;
    const features = new Set(b.enabledFeatures);

    const uses: string[] = [];
    if (features.has('qr-ordering')) uses.push('qr');
    if (online.enabled === true) uses.push('online');
    if (features.has('reservations')) uses.push('reservation');
    if (features.has('tables')) uses.push('waitlist');
    if (features.has('loyalty')) uses.push('loyalty');
    if (features.has('campaigns')) uses.push('campaigns');
    // Notice 1.2 (CX8): guests who order can review (what is public, what
    // stays with the business), and delivery shares the address with a rider.
    if (features.has('qr-ordering') || online.enabled === true) {
      uses.push('reviews');
    }
    // Notice 1.3 (CX10): order updates by text, email and (once turned on)
    // browser notifications.
    if (online.enabled === true || features.has('qr-ordering')) {
      uses.push('notifications');
    }
    if (
      online.enabled === true &&
      online.acceptsDelivery === true &&
      features.has('delivery')
    ) {
      uses.push('delivery');
    }

    return {
      business: { name: b.name, slug: b.slug, locality },
      contact: { email: privacy.contactEmail, phone: privacy.contactPhone },
      noticeUrl: privacy.noticeUrl,
      uses,
      noticeVersion: GUEST_NOTICE_VERSION,
      // The guest page theme (GC1) and the guest languages (i18n PR 4),
      // from the row above: no extra query.
      storefront: (() => {
        const sf = themeOnlyStorefront(b, plan);
        return {
          theme: sf.theme,
          languages: {
            offered: [...sf.languages.offered],
            default: sf.languages.default,
          },
        };
      })(),
    };
  }
}
