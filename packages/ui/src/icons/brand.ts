/**
 * Brand marks for links to other services (the guest pages' social links,
 * guest-customization-plan §7.1). Drawn by `BrandIcon` from
 * `brand-icons.svg` (Simple Icons, CC0 1.0), monochrome in `currentColor`.
 */
export const BRAND_ICONS = ['instagram', 'facebook', 'whatsapp', 'google', 'x', 'youtube'] as const;
export type BrandIconName = (typeof BRAND_ICONS)[number];
