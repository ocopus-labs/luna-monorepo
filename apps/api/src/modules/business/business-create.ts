import type { BusinessId, UserId } from '@ocopus/domain';
import { BadRequestException } from '@nestjs/common';
import {
  businessTimeZoneFor,
  DEFAULT_FINANCIAL_YEAR_START,
  defaultFinancialYearStart,
  defaultPricesIncludeTax,
  isWarehouse,
} from '@ocopus/domain';
import { Prisma } from '@prisma/client';
import { getDefaultFeatures } from './config/feature-registry';
import { initialOnboardingState } from 'src/modules/onboarding';
import { USER_ROLES, getRolePermissions } from 'src/lib/auth/roles.constants';
import { CreateBusinessDto } from './dto';
import { Business } from './interfaces';
import {
  addressRecord,
  contactRecord,
  locationColumns,
} from './business-records';

/**
 * CH-3: the steps of `BusinessService.create`: validate the kind, work out
 * the new row (time zone, tax defaults, features, franchise link), then the
 * writes that commit with it (owner membership, plan, audit, defaults).
 */

/** Creating as a location under a franchise (`FranchiseService.createBusiness`). */
export interface FranchiseCreateContext {
  franchiseId: string;
  configSource?: string;
  /**
   * QA ONB-4: the brand's own prices-include-GST choice, read from its
   * existing outlets (`FranchiseService.createBusiness`), so a new outlet
   * prices the shared brand catalog like its siblings. Absent = the
   * type's default (`defaultPricesIncludeTax`).
   */
  pricesIncludeTax?: boolean;
  /**
   * RX-35: writes that must commit with the new outlet (the franchise
   * audit row), run last inside the create transaction.
   */
  inTx?: (tx: Prisma.TransactionClient, business: Business) => Promise<void>;
}

/**
 * The business kind (`store` by default). RX-08: a warehouse belongs to the
 * brand it supplies, so only the franchise create path makes one.
 */
export function creatableBusinessKind(
  dto: CreateBusinessDto,
  franchiseContext: FranchiseCreateContext | undefined,
): string {
  const businessKind = dto.businessKind ?? 'store';
  if (isWarehouse(businessKind) && !franchiseContext) {
    throw new BadRequestException({
      code: 'WAREHOUSE_NEEDS_FRANCHISE',
      message:
        'A warehouse is created from your franchise, so it belongs to the brand it supplies.',
    });
  }
  return businessKind;
}

/**
 * FY boundaries and invoice numbers are read in this zone: an Indian
 * business sent the UTC default would start its financial year at 05:30
 * IST, so it gets Asia/Kolkata. Other countries keep what they sent.
 */
function createTimezone(dto: CreateBusinessDto): string {
  return (
    businessTimeZoneFor(dto.settings.timezone, {
      country: dto.address.country,
      currency: dto.settings.currency,
    }) ?? dto.settings.timezone
  );
}

/**
 * The new row's `settings.tax` (empty when nothing differs from defaults).
 *
 * Invoices and credit notes number per financial year. In India that is
 * April to March, so an Indian business starts on April; stored here so the
 * series doesn't move if the address changes later. Everyone else keeps
 * today's default (the calendar year, not stored).
 *
 * QA ONB-4: a retail shop sells at the printed MRP, which includes GST, so a
 * new retail business starts with tax-inclusive prices (the owner confirms or
 * changes it in setup's Payments step). Only new rows: an existing business
 * keeps whatever it stored. A brand outlet follows its brand (one catalog,
 * one price convention).
 */
function initialTaxSettings(
  dto: CreateBusinessDto,
  franchiseContext: FranchiseCreateContext | undefined,
): Record<string, unknown> {
  const fyStart = defaultFinancialYearStart({
    country: dto.address.country,
    currency: dto.settings.currency,
  });
  const pricesIncludeTax =
    franchiseContext?.pricesIncludeTax ?? defaultPricesIncludeTax(dto.type);
  return {
    ...(fyStart !== DEFAULT_FINANCIAL_YEAR_START
      ? { financialYearStart: fyStart }
      : {}),
    ...(pricesIncludeTax ? { pricesIncludeTax: true } : {}),
  };
}

/** The optional onboarding settings the DTO carries, only when sent. */
function optionalCreateSettings(
  settings: CreateBusinessDto['settings'],
): Record<string, unknown> {
  // The DTO accepts these; before this they passed validation and were then
  // dropped here, so onboarding collected hours/payment methods that never
  // reached the row.
  return {
    ...(settings.businessHours
      ? { businessHours: settings.businessHours }
      : {}),
    ...(settings.serviceCharge != null
      ? { serviceCharge: settings.serviceCharge }
      : {}),
    ...(settings.palette ? { palette: settings.palette } : {}),
    ...(settings.paymentMethods
      ? { paymentMethods: settings.paymentMethods }
      : {}),
  };
}

function createSettings(
  dto: CreateBusinessDto,
  timezone: string,
  franchiseContext: FranchiseCreateContext | undefined,
): Record<string, unknown> {
  const initialTax = initialTaxSettings(dto, franchiseContext);
  return {
    timezone,
    currency: dto.settings.currency,
    taxRate: dto.settings.taxRate || '0',
    ...(Object.keys(initialTax).length ? { tax: initialTax } : {}),
    ...optionalCreateSettings(dto.settings),
  };
}

/** The atomic franchise link (see `BusinessService.create`). */
function franchiseLink(franchiseContext: FranchiseCreateContext | undefined) {
  if (!franchiseContext) return {};
  const joinedAt = new Date();
  return {
    franchiseId: franchiseContext.franchiseId,
    configSource: franchiseContext.configSource ?? 'hybrid',
    // LOC-1 (franchise-plan F2 subset): created by the HQ, so a company
    // outlet with manager access, joined now.
    franchiseRelation: 'company',
    hqAccess: 'manager',
    franchiseJoinedAt: joinedAt,
    // ML-1: born in the brand, so nothing before the join to show or hide.
    franchiseVisibleFrom: joinedAt,
  };
}

export interface NewBusinessInput {
  dto: CreateBusinessDto;
  ownerId: UserId;
  slug: string;
  businessKind: string;
  logoUrl: string | undefined;
  franchiseContext: FranchiseCreateContext | undefined;
}

/** The `business.create` data for the new row. */
export function newBusinessData(
  input: NewBusinessInput,
): Prisma.BusinessUncheckedCreateInput {
  const { dto, ownerId, slug, businessKind, logoUrl, franchiseContext } = input;
  const timezone = createTimezone(dto);
  const defaultFeatures = getDefaultFeatures(
    dto.type || 'restaurant',
    businessKind,
  );
  return {
    name: dto.name,
    slug,
    type: dto.type,
    businessKind,
    logo: logoUrl,
    description: dto.description,
    ownerId,
    enabledFeatures: defaultFeatures,
    // Setup starts server-side: essentials done, resume at features.
    onboardingState: initialOnboardingState(
      defaultFeatures,
    ) as Prisma.InputJsonValue,
    address: addressRecord(dto.address),
    ...locationColumns(dto.address),
    contact: contactRecord(dto.contact),
    businessInfo: {
      type: dto.type,
      subType: dto.subType || null,
    },
    settings: createSettings(
      dto,
      timezone,
      franchiseContext,
    ) as Prisma.InputJsonValue,
    // Mirrored into real columns: analytics and cross-tenant aggregation
    // need to read these in a query, which a JSON blob can't support. The
    // blob above stays for backward compat -- the columns are the source of
    // truth. Keep the two in sync on every write path.
    currency: dto.settings.currency,
    timezone,
    status: 'active',
    // ML-1: its first owner has it from creation (`owner_since`).
    ownerSince: new Date(),
    // Atomic franchise link -- see the note on `BusinessService.create`.
    ...franchiseLink(franchiseContext),
  };
}

/** The new business's default expense categories. */
export const DEFAULT_EXPENSE_CATEGORIES = [
  {
    name: 'Rent & Lease',
    color: '#ef4444',
    description: 'Rent, lease payments, and property costs',
  },
  {
    name: 'Utilities',
    color: '#f97316',
    description: 'Electricity, water, gas, internet, phone',
  },
  {
    name: 'Supplies',
    color: '#22c55e',
    description: 'Office and operational supplies',
  },
  {
    name: 'Salaries & Wages',
    color: '#6366f1',
    description: 'Employee salaries, wages, and benefits',
  },
  {
    name: 'Food & Ingredients',
    color: '#eab308',
    description: 'Raw materials and ingredients',
  },
  {
    name: 'Maintenance',
    color: '#06b6d4',
    description: 'Equipment repair and maintenance',
  },
  {
    name: 'Marketing',
    color: '#a855f7',
    description: 'Advertising, promotions, and marketing',
  },
  {
    name: 'Transport',
    color: '#64748b',
    description: 'Delivery, fuel, and transportation costs',
  },
  {
    name: 'Taxes & Licenses',
    color: '#ec4899',
    description: 'Government taxes, permits, and licenses',
  },
  {
    name: 'Miscellaneous',
    color: '#14b8a6',
    description: 'Other uncategorized expenses',
  },
];

/**
 * Creating a business cancels a pending account deletion (BE-12, Q69): an
 * owner can't be anonymised, and the wizard told them so.
 */
export async function cancelOwnerDeletion(
  tx: Prisma.TransactionClient,
  ownerId: UserId,
): Promise<void> {
  await tx.user.updateMany({
    where: { id: ownerId, deletionRequestedAt: { not: null } },
    data: { deletionRequestedAt: null },
  });
}

/** The owner's active membership with the owner role's permissions. */
export async function createOwnerMembership(
  tx: Prisma.TransactionClient,
  businessId: BusinessId,
  ownerId: UserId,
): Promise<void> {
  await tx.businessUser.create({
    data: {
      businessId,
      userId: ownerId,
      role: USER_ROLES.RESTAURANT_OWNER,
      status: 'active',
      permissions: getRolePermissions(USER_ROLES.RESTAURANT_OWNER),
    },
  });
}

/** The `business.create` audit row. */
export async function auditBusinessCreated(
  tx: Prisma.TransactionClient,
  input: {
    business: Business;
    ownerId: UserId;
    businessKind: string;
    planKind: string;
    franchiseContext: FranchiseCreateContext | undefined;
  },
): Promise<void> {
  const { business, ownerId, businessKind, planKind, franchiseContext } = input;
  await tx.auditLog.create({
    data: {
      businessId: business.id,
      userId: ownerId,
      action: 'business.create',
      resource: 'business',
      resourceId: business.id,
      details: {
        businessName: business.name,
        businessType: business.type,
        ...(isWarehouse(businessKind) && { businessKind }),
        plan: planKind,
        ...(franchiseContext
          ? { franchiseId: franchiseContext.franchiseId }
          : {}),
      },
    },
  });
}

/** Seed the default expense categories. */
export async function seedExpenseCategories(
  tx: Prisma.TransactionClient,
  businessId: BusinessId,
): Promise<void> {
  await tx.expenseCategory.createMany({
    data: DEFAULT_EXPENSE_CATEGORIES.map((cat) => ({
      businessId,
      ...cat,
    })),
  });
}
