import {
  parsePublicStorefront,
  type GuestDayHours,
  type MenuItem,
  type PublicStorefront,
  type StoreMenu,
  type StoreHomeAction,
  type StoreMenuCategory,
} from '@ocopus/client-core';
import {
  BUSINESS_PALETTES,
  WEEKDAYS,
  type BusinessPalette,
  type StorefrontSurface,
  type Weekday,
} from '@ocopus/domain/browser';

/**
 * Settings › Guest pages' live preview (GC3): the settings screen renders the
 * real guest components in a same-origin frame (`…/settings/guest-pages/preview`)
 * so the guest page's own breakpoints apply at the frame's width (a phone
 * frame on a desktop screen gets the phone layout). The screen posts the
 * draft's guest slice on every change; nothing is saved or fetched by the
 * frame. Both sides check the other's origin and window.
 */

export const PREVIEW_MESSAGE = 'luna:guest-preview';
export const PREVIEW_READY = 'luna:guest-preview-ready';

/** What the preview shows: a menu surface, or the business home (CX2, on the online slice). */
export type PreviewView = StorefrontSurface | 'home';

const HOME_ACTIONS: readonly StoreHomeAction[] = ['order', 'menu', 'book', 'reviews', 'call', 'directions'];

export interface PreviewPayload {
  readonly surface: StorefrontSurface;
  /** `home` renders the business home with the online slice (CX2). */
  readonly page: 'menu' | 'home';
  /** The home's actions as guests would get them (the draft's hidden ones removed). */
  readonly homeActions: readonly StoreHomeAction[];
  readonly dark: boolean;
  readonly palette: BusinessPalette;
  readonly storefront: PublicStorefront;
  readonly name: string;
  readonly logo: string | null;
  readonly currency: string;
  readonly timeZone: string;
  readonly hours: readonly GuestDayHours[] | null;
  readonly menu: StoreMenu;
  /** The status line under the name ("Open now", "Table 4 · Dine in"). */
  readonly status: string;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);

function menuItem(raw: unknown): MenuItem | null {
  const r = obj(raw);
  if (typeof r.id !== 'string' || typeof r.name !== 'string') return null;
  return {
    id: r.id,
    categoryId: str(r.categoryId),
    name: r.name,
    description: str(r.description),
    price: typeof r.price === 'number' && Number.isFinite(r.price) ? r.price : 0,
    image: typeof r.image === 'string' ? r.image : null,
    veg: typeof r.veg === 'boolean' ? r.veg : null,
    tags: Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === 'string') : [],
    isAvailable: r.isAvailable !== false,
    avgRating: null,
    reviewCount: 0,
    likedPercent: null,
    groups: [],
    removals: [],
  };
}

/** The frame's side: a message from the settings screen → the payload, or null. */
export function parsePreviewMessage(data: unknown): PreviewPayload | null {
  const m = obj(data);
  if (m.type !== PREVIEW_MESSAGE) return null;
  const p = obj(m.payload);
  const palette = (BUSINESS_PALETTES as readonly string[]).includes(p.palette as string)
    ? (p.palette as BusinessPalette)
    : BUSINESS_PALETTES[0];
  const categories = (Array.isArray(obj(p.menu).categories) ? (obj(p.menu).categories as unknown[]) : [])
    .map((c): StoreMenuCategory | null => {
      const r = obj(c);
      if (typeof r.id !== 'string' || typeof r.name !== 'string') return null;
      const items = (Array.isArray(r.items) ? r.items : []).map(menuItem).filter((i): i is MenuItem => !!i);
      return { id: r.id, name: r.name, description: str(r.description), items };
    })
    .filter((c): c is StoreMenuCategory => !!c);
  const time = (v: unknown) => (typeof v === 'string' && /^\d{2}:\d{2}$/.test(v) ? v : null);
  const hours = Array.isArray(p.hours)
    ? p.hours
        .map((h) => obj(h))
        .filter((h) => (WEEKDAYS as readonly unknown[]).includes(h.day))
        .map((h) => ({ day: h.day as Weekday, open: time(h.open), close: time(h.close) }))
    : null;
  return {
    surface: p.surface === 'table' ? 'table' : 'online',
    page: p.page === 'home' ? 'home' : 'menu',
    homeActions: Array.isArray(p.homeActions)
      ? HOME_ACTIONS.filter((a) => (p.homeActions as unknown[]).includes(a))
      : [],
    dark: p.dark === true,
    palette,
    // The same defensive parse the guest pages run on the API's slice.
    storefront: parsePublicStorefront(p.storefront, palette),
    name: str(p.name),
    logo: typeof p.logo === 'string' && /^https:\/\//.test(p.logo) ? p.logo : null,
    currency: str(p.currency, 'INR'),
    timeZone: str(p.timeZone, 'Asia/Kolkata'),
    hours,
    menu: { categories },
    status: str(p.status),
  };
}
