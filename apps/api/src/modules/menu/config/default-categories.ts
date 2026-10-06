/**
 * Starter catalog categories seeded per business type.
 *
 * Extracted from `menu.service.ts` so it can be asserted against the canonical
 * business-type list. It had drifted the same way every other per-vertical map
 * did: a `hotel` key for a type nobody can create, and no entry for `food_truck`
 * or `other`. A missing entry is silent — the vertical falls back to the
 * restaurant categories, so a salon would be seeded with Appetizers and Main
 * Course and someone would have to notice and delete them by hand.
 *
 * `default-categories.spec.ts` asserts this map covers every type in
 * `BUSINESS_TYPES` and carries no extras.
 */
export interface DefaultCategory {
  name: string;
  description: string;
}

export const DEFAULT_CATEGORIES: Record<string, DefaultCategory[]> = {
  restaurant: [
    {
      name: 'Appetizers',
      description: 'Start your meal with these delicious appetizers',
    },
    { name: 'Main Course', description: 'Hearty main dishes' },
    { name: 'Beverages', description: 'Refreshing drinks' },
    { name: 'Desserts', description: 'Sweet treats to end your meal' },
    { name: 'Sides', description: 'Perfect accompaniments' },
  ],
  cafe: [
    {
      name: 'Hot Drinks',
      description: 'Coffee, tea, and other hot beverages',
    },
    {
      name: 'Cold Drinks',
      description: 'Iced coffees, smoothies, and cold beverages',
    },
    { name: 'Pastries', description: 'Fresh baked goods and pastries' },
    { name: 'Sandwiches', description: 'Light meals and sandwiches' },
    { name: 'Snacks', description: 'Quick bites and light snacks' },
  ],
  bar: [
    { name: 'Cocktails', description: 'Signature and classic cocktails' },
    { name: 'Beer', description: 'Draft and bottled beers' },
    { name: 'Wine', description: 'Red, white, and sparkling wines' },
    { name: 'Spirits', description: 'Premium spirits and liquors' },
    { name: 'Bar Snacks', description: 'Appetizers and bar bites' },
  ],
  food_truck: [
    { name: 'Mains', description: 'Signature dishes off the truck' },
    { name: 'Sides', description: 'Fries, snacks and add-ons' },
    { name: 'Beverages', description: 'Drinks and refreshments' },
    { name: 'Combos', description: 'Meal deals and value combos' },
    { name: 'Specials', description: "Today's limited specials" },
  ],
  salon: [
    {
      name: 'Haircuts',
      description: 'Hair cutting and styling services',
    },
    { name: 'Coloring', description: 'Hair coloring and highlights' },
    { name: 'Treatments', description: 'Hair and scalp treatments' },
    {
      name: 'Styling',
      description: 'Blowouts and special occasion styling',
    },
    { name: 'Products', description: 'Retail hair care products' },
  ],
  spa: [
    { name: 'Massages', description: 'Massage therapy services' },
    { name: 'Facials', description: 'Facial treatments and skincare' },
    {
      name: 'Body Treatments',
      description: 'Body wraps, scrubs, and treatments',
    },
    { name: 'Packages', description: 'Spa day packages and combos' },
    { name: 'Products', description: 'Skincare and wellness products' },
  ],
  gym: [
    { name: 'Memberships', description: 'Gym membership plans' },
    {
      name: 'Personal Training',
      description: 'One-on-one training sessions',
    },
    { name: 'Group Classes', description: 'Fitness group classes' },
    {
      name: 'Supplements',
      description: 'Nutrition and supplement products',
    },
    { name: 'Merchandise', description: 'Gym apparel and accessories' },
  ],
  retail: [
    {
      name: 'New Arrivals',
      description: 'Latest products and new stock',
    },
    { name: 'Best Sellers', description: 'Top-selling products' },
    { name: 'Sale', description: 'Discounted items on sale' },
    { name: 'Accessories', description: 'Add-on accessories and extras' },
    { name: 'Gift Cards', description: 'Gift cards and vouchers' },
  ],
  clinic: [
    {
      name: 'Consultations',
      description: 'Medical consultations and check-ups',
    },
    {
      name: 'Treatments',
      description: 'Medical treatments and procedures',
    },
    { name: 'Lab Tests', description: 'Diagnostic and laboratory tests' },
    { name: 'Medications', description: 'Prescribed medications' },
    {
      name: 'Wellness',
      description: 'Preventive care and wellness packages',
    },
  ],
  other: [
    { name: 'Products', description: 'Items you sell' },
    { name: 'Services', description: 'Services you offer' },
    { name: 'Packages', description: 'Bundled offerings' },
  ],
};

/**
 * Starter categories for a business type. Falls back to restaurant for a type
 * outside `BUSINESS_TYPES` — only reachable for legacy rows, since the create
 * DTO rejects unknown types.
 */
export function getDefaultCategories(businessType: string): DefaultCategory[] {
  return (
    DEFAULT_CATEGORIES[businessType.toLowerCase()] ??
    DEFAULT_CATEGORIES.restaurant
  );
}
