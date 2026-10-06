/**
 * Migration script: populate enabledFeatures for existing businesses.
 *
 * For each business with an empty enabledFeatures array:
 * - Sets coreFeatures + defaultExtras for the business type
 * - Auto-enables features that have existing data (grandfathered):
 *   - tables: if business has any tables
 *   - inventory: if business has any inventory items
 *   - kds: if business has any kitchen stations
 *   - loyalty: if business has any loyalty accounts
 *   - team: if business has > 1 business user
 *
 * Run: npx tsx prisma/migrate-features.ts
 */

import dotenv from 'dotenv';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

const BUSINESS_TYPE_CONFIGS: Record<string, { coreFeatures: string[]; availableFeatures: string[]; defaultExtras: string[]; freeExtraSlots: number }> = {
  restaurant: { coreFeatures: ['pos', 'orders', 'customers'], availableFeatures: ['tables', 'menu', 'kds', 'reservations', 'inventory', 'expenses', 'loyalty', 'qr-ordering', 'team', 'analytics'], defaultExtras: ['tables', 'menu'], freeExtraSlots: 3 },
  cafe: { coreFeatures: ['pos', 'orders', 'customers'], availableFeatures: ['tables', 'menu', 'inventory', 'expenses', 'loyalty', 'team', 'analytics'], defaultExtras: ['menu'], freeExtraSlots: 2 },
  bar: { coreFeatures: ['pos', 'orders', 'customers'], availableFeatures: ['tables', 'menu', 'inventory', 'expenses', 'loyalty', 'team', 'analytics'], defaultExtras: ['tables', 'menu'], freeExtraSlots: 3 },
  salon: { coreFeatures: ['pos', 'orders', 'customers'], availableFeatures: ['appointments', 'services', 'inventory', 'loyalty', 'expenses', 'team', 'analytics'], defaultExtras: ['appointments', 'services'], freeExtraSlots: 3 },
  gym: { coreFeatures: ['pos', 'orders', 'customers'], availableFeatures: ['memberships', 'classes', 'inventory', 'loyalty', 'expenses', 'team', 'analytics'], defaultExtras: ['memberships', 'classes'], freeExtraSlots: 3 },
  clinic: { coreFeatures: ['pos', 'orders', 'customers'], availableFeatures: ['appointments', 'services', 'inventory', 'expenses', 'team', 'analytics'], defaultExtras: ['appointments', 'services'], freeExtraSlots: 3 },
  retail: { coreFeatures: ['pos', 'orders', 'customers'], availableFeatures: ['inventory', 'loyalty', 'expenses', 'team', 'analytics'], defaultExtras: ['inventory'], freeExtraSlots: 2 },
};

const DEFAULT_CONFIG = { coreFeatures: ['pos', 'orders', 'customers'], availableFeatures: ['inventory', 'expenses', 'team', 'analytics'], defaultExtras: [], freeExtraSlots: 2 };

async function main() {
  dotenv.config();
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });

  try {
    const businesses = await prisma.restaurant.findMany({
      where: {
        OR: [
          { enabledFeatures: { isEmpty: true } },
          { enabledFeatures: { equals: [] } },
        ],
      },
      select: {
        id: true,
        type: true,
        _count: {
          select: {
            tables: true,
            inventoryItems: true,
            kitchenStations: true,
            loyaltyAccounts: true,
            businessUsers: true,
          },
        },
      },
    });

    console.log(`Found ${businesses.length} businesses with empty enabledFeatures`);

    let updated = 0;
    for (const biz of businesses) {
      const config = BUSINESS_TYPE_CONFIGS[biz.type] ?? DEFAULT_CONFIG;
      const features = new Set([...config.coreFeatures, ...config.defaultExtras]);

      // Grandfather: auto-enable features with existing data
      const available = new Set(config.availableFeatures);
      if (biz._count.tables > 0 && available.has('tables')) features.add('tables');
      if (biz._count.inventoryItems > 0 && available.has('inventory')) features.add('inventory');
      if (biz._count.kitchenStations > 0 && available.has('kds')) features.add('kds');
      if (biz._count.loyaltyAccounts > 0 && available.has('loyalty')) features.add('loyalty');
      if (biz._count.businessUsers > 1 && available.has('team')) features.add('team');

      await prisma.restaurant.update({
        where: { id: biz.id },
        data: { enabledFeatures: Array.from(features) },
      });

      console.log(`  [${biz.id}] type=${biz.type} → ${Array.from(features).join(', ')}`);
      updated++;
    }

    console.log(`\nDone. Updated ${updated} businesses.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
