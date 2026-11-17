import { assertBooksOpen, touchAccounting } from 'src/lib/accounting';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { Prisma, type Supplier } from '@prisma/client';
import {
  BRAND_SUPPLIER_MANAGED_FIELDS,
  canSeeStockCost,
  findIndianState,
  gstinParts,
  isGstStateCode,
  supplierCodeKey,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import { validateRegistrationNumber } from 'src/modules/tax';
import { decryptField, encryptField } from 'src/lib/crypto';
import { outletCoverage } from 'src/lib/billing';
import { TenantContext } from 'src/lib/tenant';
import { generateCsv, isUniqueViolation, normalizePhone } from 'src/lib/common';
import type {
  CreateSupplierDto,
  SupplierBankDetailsDto,
  SupplierBankInputDto,
  SupplierDto,
  UpdateSupplierDto,
} from './dto/supplier.dto';

export interface SupplierActor {
  userId: string;
  /** The caller's business role: money fields are hidden from STAFF. */
  role?: string | null;
  context?: { ipAddress?: string; userAgent?: string };
}

/** Trimmed, whitespace collapsed, case-folded: the uniqueness key (Q22). */
export function supplierNameKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Most suppliers one CSV export holds; more is a 413 `EXPORT_TOO_LARGE`. */
export const SUPPLIER_EXPORT_MAX_ROWS = 5000;

/** The sealed bank columns for `bank` (undefined: unchanged; null: removed). */
export function sealSupplierBank(bank: SupplierBankInputDto | null): {
  bankDetails: string | null;
  bankAccountLast4: string | null;
} {
  if (!bank) return { bankDetails: null, bankAccountLast4: null };
  const plain: SupplierBankDetailsDto = {
    holder: bank.holder ?? null,
    accountNumber: bank.accountNumber,
    ifsc: bank.ifsc,
  };
  return {
    bankDetails: encryptField(JSON.stringify(plain)),
    bankAccountLast4: bank.accountNumber.slice(-4),
  };
}

/** Opens `bank_details`; null when empty or when no key opens it. */
export function openSupplierBank(
  sealed: string | null | undefined,
): SupplierBankDetailsDto | null {
  if (!sealed) return null;
  const plain = decryptField(sealed);
  if (!plain) return null;
  try {
    const v = JSON.parse(plain) as Partial<SupplierBankDetailsDto>;
    if (typeof v.accountNumber !== 'string' || typeof v.ifsc !== 'string') {
      return null;
    }
    return {
      holder: typeof v.holder === 'string' ? v.holder : null,
      accountNumber: v.accountNumber,
      ifsc: v.ifsc,
    };
  } catch {
    // An envelope no key opens comes back as the envelope outside production.
    return null;
  }
}

/**
 * RX-51: the brand-managed fields (`BRAND_SUPPLIER_MANAGED_FIELDS`) this
 * update would change on a linked supplier. A field sent with the value it
 * already has (the edit form sends every field) is not a change; bank
 * details can't be compared without opening them, so any `bank` sent is.
 */
export function brandManagedChanges(
  dto: UpdateSupplierDto,
  before: Supplier,
): string[] {
  const norm = (v: unknown) =>
    v === undefined || v === null || v === '' ? null : v;
  const same = (a: unknown, b: unknown) => norm(a) === norm(b);
  const out: string[] = [];
  for (const f of BRAND_SUPPLIER_MANAGED_FIELDS) {
    const sent = (dto as Record<string, unknown>)[f];
    if (sent === undefined) continue;
    let changed: boolean;
    switch (f) {
      case 'name':
        changed =
          supplierNameKey(String(sent ?? '')) !== before.nameKey ||
          String(sent).trim().replace(/\s+/g, ' ') !== before.name;
        break;
      case 'code':
        changed = !same(supplierCodeKey(sent as string | null), before.code);
        break;
      case 'phone':
        changed = !same(
          sent == null ? null : (normalizePhone(sent as string) ?? sent),
          before.phone,
        );
        break;
      case 'email':
        changed = !same(
          typeof sent === 'string' ? sent.toLowerCase() : sent,
          before.email,
        );
        break;
      case 'categories': {
        const a = [...new Set((sent as string[] | null) ?? [])].sort();
        const b = [...before.categories].sort();
        changed = a.join('\u0000') !== b.join('\u0000');
        break;
      }
      case 'bank':
        // Removing bank details that aren't there is no change.
        changed = !(sent === null && !before.bankDetails);
        break;
      default:
        changed = !same(sent, (before as Record<string, unknown>)[f]);
    }
    if (changed) out.push(f);
  }
  return out;
}

/** Audit field names: the bank columns are reported as one `bank`. */
function auditFields(data: Record<string, unknown>): string[] {
  const out = new Set<string>();
  for (const k of Object.keys(data)) {
    if (k === 'nameKey' || k === 'openingBalanceCurrency') continue;
    out.add(k === 'bankDetails' || k === 'bankAccountLast4' ? 'bank' : k);
  }
  return [...out];
}

/** Which unique key a P2002 names, when its meta says (the driver adapter's meta varies). */
function uniqueTarget(err: unknown): 'name' | 'code' | null {
  const meta = JSON.stringify((err as { meta?: unknown })?.meta ?? {});
  if (/name_?key/i.test(meta)) return 'name';
  if (/\bcode\b/i.test(meta)) return 'code';
  return null;
}

/**
 * Suppliers (PRD 09 §5.2, BE-21, BE-INV-18; RX-02 supplier v2). Every query
 * is scoped by `businessId`; names are unique per business ignoring case and
 * spacing (409 `SUPPLIER_NAME_TAKEN`), codes ignoring case (409
 * `SUPPLIER_CODE_TAKEN`); a supplier named on a PO or reorder rule can only
 * be archived (409 `SUPPLIER_HAS_PURCHASE_ORDERS`). Contacts are business
 * data, not end-customer PII, so they are stored in plaintext; bank details
 * are sealed with `encryptField` and only their last 4 digits are shown
 * (retail-ERP plan §5). With a GSTIN, the state code and PAN come from it.
 * The opening balance is money: STAFF never sees it.
 */
@Injectable()
export class SupplierService {
  private readonly logger = new Logger(SupplierService.name);

  constructor(private readonly prisma: PrismaService) {}

  private static view(
    s: Supplier & { _count?: { purchaseOrders: number } },
    role: string | null | undefined,
    liveBrand: ReadonlySet<string> = new Set(),
  ): SupplierDto {
    const money = canSeeStockCost(role);
    return {
      id: s.id,
      name: s.name,
      code: s.code ?? null,
      contactPerson: s.contactPerson,
      phone: s.phone,
      email: s.email,
      address: s.address,
      city: s.city ?? null,
      pincode: s.pincode ?? null,
      stateCode: s.stateCode ?? null,
      categories: s.categories,
      paymentTerms: s.paymentTerms,
      creditDays: s.creditDays ?? null,
      taxId: s.taxId,
      pan: s.pan ?? null,
      bankAccountLast4: money ? (s.bankAccountLast4 ?? null) : null,
      openingBalance: money
        ? new Prisma.Decimal(s.openingBalance ?? 0).toFixed(2)
        : null,
      openingBalanceOn:
        money && s.openingBalanceOn
          ? s.openingBalanceOn.toISOString().slice(0, 10)
          : null,
      openingBalanceCurrency: money ? (s.openingBalanceCurrency ?? null) : null,
      notes: s.notes,
      status: s.status === 'inactive' ? 'inactive' : 'active',
      purchaseOrderCount: s._count?.purchaseOrders ?? 0,
      brandSupplierId: s.brandSupplierId ?? null,
      brandManaged: !!s.brandSupplierId && liveBrand.has(s.brandSupplierId),
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    };
  }

  /** GSTIN at launch (India only); the validator is chosen by regime. */
  static checkTaxId(taxId: string | null | undefined) {
    if (!taxId) return;
    const check = validateRegistrationNumber('gst_india', taxId);
    if (!check.valid) {
      throw new BadRequestException({
        code: 'TAX_REGISTRATION_INVALID',
        message: 'Enter a valid 15-character GSTIN.',
        details: { field: 'taxId', error: check.error ?? null },
      });
    }
  }

  /**
   * State code and PAN after this write. A GSTIN decides both (a different
   * one sent is a 400); without one, a typed state must be a GST state code.
   * Returns only the columns to write (none when nothing about them changed).
   */
  static identity(
    dto: Pick<CreateSupplierDto, 'taxId' | 'stateCode' | 'pan'>,
    before?: Pick<Supplier, 'taxId' | 'stateCode' | 'pan'> | null,
  ): { stateCode?: string | null; pan?: string | null } {
    const touched =
      dto.taxId !== undefined ||
      dto.stateCode !== undefined ||
      dto.pan !== undefined;
    if (before && !touched) return {};
    const taxId = dto.taxId !== undefined ? dto.taxId : (before?.taxId ?? null);
    const parts = gstinParts(taxId);
    if (parts) {
      if (dto.stateCode && dto.stateCode !== parts.stateCode) {
        throw new BadRequestException({
          code: 'SUPPLIER_STATE_MISMATCH',
          message: `The GSTIN is registered in state ${parts.stateCode}. Leave State empty or pick that one.`,
          details: { field: 'stateCode', expected: parts.stateCode },
        });
      }
      if (dto.pan && dto.pan !== parts.pan) {
        throw new BadRequestException({
          code: 'SUPPLIER_PAN_MISMATCH',
          message: `The PAN in this GSTIN is ${parts.pan}. Leave PAN empty or enter that one.`,
          details: { field: 'pan', expected: parts.pan },
        });
      }
      return { stateCode: parts.stateCode, pan: parts.pan };
    }
    const stateCode =
      dto.stateCode !== undefined ? dto.stateCode : (before?.stateCode ?? null);
    if (stateCode && !isGstStateCode(stateCode)) {
      throw new BadRequestException({
        code: 'SUPPLIER_STATE_INVALID',
        message: 'Pick the state from the list.',
        details: { field: 'stateCode' },
      });
    }
    const pan = dto.pan !== undefined ? dto.pan : (before?.pan ?? null);
    return { stateCode, pan };
  }

  private static phoneOf(phone: string | null | undefined) {
    if (phone == null) return phone;
    return normalizePhone(phone) ?? phone;
  }

  private static taken(name: string) {
    return new ConflictException({
      code: 'SUPPLIER_NAME_TAKEN',
      message: `A supplier named ${name} already exists.`,
      details: { field: 'name', supplier: name },
    });
  }

  /**
   * The 409 for a unique violation that slipped past the pre-checks (a
   * racing writer). The meta names the key when the adapter fills it in;
   * otherwise the code clash is looked up (business-scoped) after the failed
   * transaction, and anything else is the name.
   */
  private async clash(
    err: unknown,
    businessId: string,
    name: string,
    code: string | null | undefined,
    exceptId?: string,
  ): Promise<ConflictException> {
    let target = uniqueTarget(err);
    if (!target && code) {
      const hit = await this.prisma.supplier.findFirst({
        where: {
          businessId,
          code,
          ...(exceptId && { id: { not: exceptId } }),
        },
        select: { id: true },
      });
      target = hit ? 'code' : 'name';
    }
    return target === 'code' && code
      ? SupplierService.codeTaken(code)
      : SupplierService.taken(name);
  }

  private static codeTaken(code: string) {
    return new ConflictException({
      code: 'SUPPLIER_CODE_TAKEN',
      message: `Another supplier already has the code ${code}.`,
      details: { field: 'code', code },
    });
  }

  /** 409 when another supplier of this business has `code`. */
  private static async assertCodeFree(
    tx: Pick<Prisma.TransactionClient, 'supplier'>,
    businessId: string,
    code: string | null | undefined,
    exceptId?: string,
  ) {
    if (!code) return;
    const clash = await tx.supplier.findFirst({
      where: {
        businessId,
        code,
        ...(exceptId && { id: { not: exceptId } }),
      },
      select: { id: true },
    });
    if (clash) throw SupplierService.codeTaken(code);
  }

  /**
   * Opening balance columns. The currency is stamped from the business only
   * when the amount is written with a new value (or has no currency yet), so
   * an unrelated edit after a currency change never relabels the old amount.
   * The as-of date must be a real calendar date (`2026-02-30` is a 400).
   */
  private static async openingBalanceData(
    tx: Pick<Prisma.TransactionClient, 'business'>,
    businessId: string,
    dto: Pick<CreateSupplierDto, 'openingBalance' | 'openingBalanceOn'>,
    before?: Pick<Supplier, 'openingBalance' | 'openingBalanceCurrency'> | null,
  ): Promise<{
    openingBalance?: Prisma.Decimal;
    openingBalanceOn?: Date | null;
    openingBalanceCurrency?: string;
  }> {
    const out: {
      openingBalance?: Prisma.Decimal;
      openingBalanceOn?: Date | null;
      openingBalanceCurrency?: string;
    } = {};
    if (dto.openingBalance !== undefined && dto.openingBalance !== null) {
      const amount = new Prisma.Decimal(dto.openingBalance).toDecimalPlaces(
        2,
        Prisma.Decimal.ROUND_HALF_UP,
      );
      const unchanged =
        !!before &&
        amount.equals(before.openingBalance ?? 0) &&
        !!before.openingBalanceCurrency;
      if (!unchanged) {
        out.openingBalance = amount;
        const biz = await tx.business.findFirst({
          where: { id: businessId },
          select: { currency: true },
        });
        out.openingBalanceCurrency = biz?.currency ?? 'INR';
      }
    }
    if (dto.openingBalanceOn !== undefined) {
      const key = dto.openingBalanceOn;
      const date = key ? new Date(`${key}T00:00:00.000Z`) : null;
      if (
        key &&
        (!date ||
          Number.isNaN(date.getTime()) ||
          date.toISOString().slice(0, 10) !== key)
      ) {
        throw new BadRequestException({
          code: 'INVALID_DATE',
          message: 'Use a real date like 2026-04-01.',
          details: { field: 'openingBalanceOn' },
        });
      }
      out.openingBalanceOn = date;
      // RX-45: never dated into a closed month (409 PERIOD_CLOSED).
      await assertBooksOpen(tx, businessId, key);
    }
    return out;
  }

  /** Whether the update changes the opening balance or its date. */
  private static touchesOpening(
    dto: Pick<UpdateSupplierDto, 'openingBalance' | 'openingBalanceOn'>,
    before: Pick<Supplier, 'openingBalance' | 'openingBalanceOn'>,
  ): boolean {
    if (dto.openingBalance !== undefined && dto.openingBalance !== null) {
      const amount = new Prisma.Decimal(dto.openingBalance).toDecimalPlaces(
        2,
        Prisma.Decimal.ROUND_HALF_UP,
      );
      if (!amount.equals(before.openingBalance ?? 0)) return true;
    }
    if (dto.openingBalanceOn !== undefined) {
      const was = before.openingBalanceOn
        ? before.openingBalanceOn.toISOString().slice(0, 10)
        : null;
      if ((dto.openingBalanceOn ?? null) !== was) return true;
    }
    return false;
  }

  /**
   * RX-07: the opening payable (and its date) locks once the supplier has a
   * bill (held or posted), a debit note or a payment: the payable ledger has
   * started from it. Checked under the supplier's row lock.
   */
  private static async assertOpeningUnlocked(
    tx: Prisma.TransactionClient,
    businessId: string,
    id: string,
  ): Promise<void> {
    const [bill, ret, payment] = await Promise.all([
      tx.purchaseBill.findFirst({
        where: { businessId, supplierId: id, status: { not: 'cancelled' } },
        select: { id: true },
      }),
      tx.purchaseReturn.findFirst({
        where: { businessId, supplierId: id },
        select: { id: true },
      }),
      // A voided payment (RX-07b) no longer counts.
      tx.vendorPayment.findFirst({
        where: { businessId, supplierId: id, voidedAt: null },
        select: { id: true },
      }),
    ]);
    if (bill || ret || payment) {
      throw new ConflictException({
        code: 'PAYABLE_OPENING_LOCKED',
        message:
          'The opening balance can’t change once this supplier has a bill, a debit note or a payment.',
        details: { field: 'openingBalance' },
      });
    }
  }

  /**
   * RX-51: whether head office still manages this outlet's linked supplier.
   * Only while the outlet is in the brand supplier's franchise, the
   * franchise is active, HQ may write to the outlet (not a console-only
   * franchisee) and the outlet is covered (Growth+ for a founder's outlet, Enterprise
   * otherwise): otherwise HQ can't
   * push to it, so the outlet edits its own supplier again.
   */
  async brandLinkLive(
    db: Pick<Prisma.TransactionClient, 'business' | 'brandSupplier'>,
    businessId: string,
    brandSupplierId: string,
  ): Promise<boolean> {
    return (await this.liveBrandLinks(businessId, [brandSupplierId], db)).has(
      brandSupplierId,
    );
  }

  /**
   * RX-51: which of these brand supplier ids head office still manages at
   * this outlet: one read of the outlet, one of the brand rows, one
   * coverage check, whatever the count.
   */
  private async liveBrandLinks(
    businessId: string,
    ids: readonly string[],
    db: Pick<Prisma.TransactionClient, 'business' | 'brandSupplier'> = this
      .prisma,
  ): Promise<Set<string>> {
    const out = new Set<string>();
    const wanted = [...new Set(ids)];
    if (!wanted.length) return out;
    const biz = await db.business.findFirst({
      where: { id: businessId },
      select: {
        franchiseId: true,
        franchiseRelation: true,
        hqAccess: true,
        status: true,
      },
    });
    if (!biz?.franchiseId || biz.status !== 'active') return out;
    if (biz.franchiseRelation === 'franchisee' && biz.hqAccess !== 'manager') {
      return out;
    }
    const brands = await db.brandSupplier.findMany({
      where: {
        id: { in: wanted },
        franchiseId: biz.franchiseId,
        franchise: { status: 'active' },
      },
      select: { id: true },
    });
    if (!brands.length) return out;
    const coverage = await TenantContext.runCrossTenant(() =>
      outletCoverage(this.prisma, [businessId]),
    );
    if (coverage.get(businessId)?.state !== 'covered') return out;
    for (const b of brands) out.add(b.id);
    return out;
  }

  async list(
    businessId: string,
    opts: { q?: string; status?: string; limit: number; offset: number },
    role?: string | null,
  ) {
    const q = opts.q?.trim();
    const where: Prisma.SupplierWhereInput = {
      businessId,
      ...(opts.status && { status: opts.status }),
      ...(q && {
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { code: { contains: q.toUpperCase() } },
          { contactPerson: { contains: q, mode: 'insensitive' } },
          { phone: { contains: q } },
          { taxId: { contains: q.toUpperCase() } },
        ],
      }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.supplier.findMany({
        where,
        include: {
          _count: {
            select: { purchaseOrders: { where: { businessId } } },
          },
        },
        orderBy: [{ status: 'asc' }, { name: 'asc' }],
        take: opts.limit,
        skip: opts.offset,
      }),
      this.prisma.supplier.count({ where }),
    ]);
    const live = await this.liveBrandLinks(
      businessId,
      rows.flatMap((r) => (r.brandSupplierId ? [r.brandSupplierId] : [])),
    );
    return {
      suppliers: rows.map((r) => SupplierService.view(r, role, live)),
      total,
    };
  }

  async get(
    businessId: string,
    id: string,
    role?: string | null,
  ): Promise<SupplierDto> {
    const row = await this.prisma.supplier.findFirst({
      where: { id, businessId },
      include: {
        _count: { select: { purchaseOrders: { where: { businessId } } } },
      },
    });
    if (!row) throw new NotFoundException('Supplier not found');
    const live = await this.liveBrandLinks(
      businessId,
      row.brandSupplierId ? [row.brandSupplierId] : [],
    );
    return SupplierService.view(row, role, live);
  }

  async create(
    businessId: string,
    dto: CreateSupplierDto,
    actor: SupplierActor,
  ): Promise<SupplierDto> {
    SupplierService.checkTaxId(dto.taxId);
    const identity = SupplierService.identity(dto);
    const name = dto.name.trim().replace(/\s+/g, ' ');
    const code = supplierCodeKey(dto.code);
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        await SupplierService.assertCodeFree(tx, businessId, code);
        const opening = await SupplierService.openingBalanceData(
          tx,
          businessId,
          dto,
        );
        const created = await tx.supplier.create({
          data: {
            businessId,
            name,
            nameKey: supplierNameKey(name),
            code,
            contactPerson: dto.contactPerson ?? null,
            phone: SupplierService.phoneOf(dto.phone) ?? null,
            email: dto.email?.toLowerCase() ?? null,
            address: dto.address ?? null,
            city: dto.city ?? null,
            pincode: dto.pincode ?? null,
            stateCode: identity.stateCode ?? null,
            categories: [...new Set(dto.categories ?? [])],
            paymentTerms: dto.paymentTerms ?? null,
            creditDays: dto.creditDays ?? null,
            taxId: dto.taxId ?? null,
            pan: identity.pan ?? null,
            ...sealSupplierBank(dto.bank ?? null),
            ...opening,
            notes: dto.notes ?? null,
            status: dto.status ?? 'active',
            createdBy: actor.userId,
          },
        });
        await tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action: 'CREATE',
            resource: 'supplier',
            resourceId: created.id,
            details: {
              name,
              ...(code && { code }),
              ...(dto.bank && { bank: 'set' }),
              ...(opening.openingBalance &&
                !opening.openingBalance.isZero() && {
                  openingBalance: opening.openingBalance.toFixed(2),
                }),
            } as object,
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
        // RX-29: an opening payable is in the books (supplier sub-ledger).
        if (opening.openingBalance && !opening.openingBalance.isZero()) {
          await touchAccounting(tx, {
            businessId,
            docType: 'supplier_opening',
            docIds: [created.id],
          });
        }
        return created;
      });
      return SupplierService.view(row, actor.role);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw await this.clash(err, businessId, name, code);
      }
      throw err;
    }
  }

  async update(
    businessId: string,
    id: string,
    dto: UpdateSupplierDto,
    actor: SupplierActor,
  ): Promise<SupplierDto> {
    SupplierService.checkTaxId(dto.taxId);
    const name =
      dto.name !== undefined ? dto.name.trim().replace(/\s+/g, ' ') : undefined;
    const code = dto.code !== undefined ? supplierCodeKey(dto.code) : undefined;
    try {
      await this.prisma.$transaction(async (tx) => {
        // RX-07: the row lock payments take first (and bill and return entry
        // take FOR SHARE), so the opening can't change under a new document.
        await tx.$queryRaw`SELECT "id" FROM "suppliers"
          WHERE "business_id" = ${businessId} AND "id" = ${id} FOR UPDATE`;
        const before = await tx.supplier.findFirst({
          where: { id, businessId },
        });
        if (!before) throw new NotFoundException('Supplier not found');
        // RX-51: a supplier linked to the brand master takes those fields
        // from head office; the outlet keeps notes, status and the opening.
        if (
          before.brandSupplierId &&
          (await this.brandLinkLive(tx, businessId, before.brandSupplierId))
        ) {
          const fields = brandManagedChanges(dto, before);
          if (fields.length) {
            throw new ConflictException({
              code: 'SUPPLIER_BRAND_MANAGED',
              message:
                'Head office manages this supplier’s details. Ask them to change it in HQ › Suppliers; you can still edit notes and status here.',
              details: { fields },
            });
          }
        }
        if (SupplierService.touchesOpening(dto, before)) {
          await SupplierService.assertOpeningUnlocked(tx, businessId, id);
        }
        const identity = SupplierService.identity(dto, before);
        if (code !== undefined) {
          await SupplierService.assertCodeFree(tx, businessId, code, id);
        }
        const opening = await SupplierService.openingBalanceData(
          tx,
          businessId,
          dto,
          before,
        );
        const data: Prisma.SupplierUpdateManyMutationInput = {
          ...(name !== undefined && { name, nameKey: supplierNameKey(name) }),
          ...(code !== undefined && { code }),
          ...(dto.contactPerson !== undefined && {
            contactPerson: dto.contactPerson,
          }),
          ...(dto.phone !== undefined && {
            phone: SupplierService.phoneOf(dto.phone),
          }),
          ...(dto.email !== undefined && {
            email: dto.email?.toLowerCase() ?? null,
          }),
          ...(dto.address !== undefined && { address: dto.address }),
          ...(dto.city !== undefined && { city: dto.city }),
          ...(dto.pincode !== undefined && { pincode: dto.pincode }),
          ...identity,
          ...(dto.categories !== undefined && {
            categories: [...new Set(dto.categories)],
          }),
          ...(dto.paymentTerms !== undefined && {
            paymentTerms: dto.paymentTerms,
          }),
          ...(dto.creditDays !== undefined && { creditDays: dto.creditDays }),
          ...(dto.taxId !== undefined && { taxId: dto.taxId }),
          ...(dto.bank !== undefined && sealSupplierBank(dto.bank)),
          ...opening,
          ...(dto.notes !== undefined && { notes: dto.notes }),
          ...(dto.status !== undefined && { status: dto.status }),
        };
        await tx.supplier.updateMany({ where: { id, businessId }, data });
        if (
          opening.openingBalance !== undefined ||
          opening.openingBalanceOn !== undefined
        ) {
          // RX-29: re-project the opening payable (amount or date moved).
          await touchAccounting(tx, {
            businessId,
            docType: 'supplier_opening',
            docIds: [id],
          });
        }
        const balanceChanged =
          opening.openingBalance !== undefined &&
          !opening.openingBalance.equals(before.openingBalance ?? 0);
        await tx.auditLog.create({
          data: {
            businessId,
            userId: actor.userId,
            action:
              dto.status && dto.status !== before.status
                ? dto.status === 'inactive'
                  ? 'supplier.archived'
                  : 'supplier.restored'
                : 'UPDATE',
            resource: 'supplier',
            resourceId: id,
            details: {
              name: name ?? before.name,
              fields: auditFields(data as Record<string, unknown>),
              ...(balanceChanged && {
                openingBalance: {
                  from: new Prisma.Decimal(before.openingBalance ?? 0).toFixed(
                    2,
                  ),
                  to: opening.openingBalance!.toFixed(2),
                },
              }),
            } as object,
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw await this.clash(err, businessId, name ?? '', code, id);
      }
      throw err;
    }
    return this.get(businessId, id, actor.role);
  }

  /**
   * The full bank details (MANAGER+ and ACCOUNTANT, by the controller), to
   * pay the supplier. Each read is audited, with no value in the row.
   */
  async bankDetails(
    businessId: string,
    id: string,
    actor: SupplierActor,
  ): Promise<SupplierBankDetailsDto | null> {
    const row = await this.prisma.supplier.findFirst({
      where: { id, businessId },
      select: { id: true, bankDetails: true },
    });
    if (!row) throw new NotFoundException('Supplier not found');
    const bank = openSupplierBank(row.bankDetails);
    if (row.bankDetails && !bank) {
      this.logger.warn(
        `supplier bank details could not be opened (business ${businessId}, supplier ${id})`,
      );
    }
    await this.prisma.auditLog.create({
      data: {
        businessId,
        userId: actor.userId,
        action: 'supplier.bank_viewed',
        resource: 'supplier',
        resourceId: id,
        details: { found: !!bank } as object,
        ipAddress: actor.context?.ipAddress,
        userAgent: actor.context?.userAgent,
      },
    });
    return bank;
  }

  /**
   * The supplier list as CSV (RX-02): MANAGER+ and ACCOUNTANT (controller).
   * No bank details (they are only ever opened one supplier at a time).
   * More rows than the cap is a 413, never a silent cut. Audited, counts only.
   */
  async exportCsv(
    businessId: string,
    opts: { status?: string },
    actor: SupplierActor,
  ): Promise<{ csv: string; rows: number }> {
    const where: Prisma.SupplierWhereInput = {
      businessId,
      ...(opts.status && { status: opts.status }),
    };
    const rows = await this.prisma.supplier.findMany({
      where,
      orderBy: [{ status: 'asc' }, { name: 'asc' }],
      take: SUPPLIER_EXPORT_MAX_ROWS + 1,
    });
    if (rows.length > SUPPLIER_EXPORT_MAX_ROWS) {
      const total = await this.prisma.supplier.count({ where });
      throw new PayloadTooLargeException({
        code: 'EXPORT_TOO_LARGE',
        message: `That's ${total} suppliers, more than the ${SUPPLIER_EXPORT_MAX_ROWS} one export holds. Export active and archived separately.`,
        details: { limit: SUPPLIER_EXPORT_MAX_ROWS, rows: total },
      });
    }
    const money = canSeeStockCost(actor.role);
    const headers = [
      'Code',
      'Name',
      'Status',
      'Contact person',
      'Phone',
      'Email',
      'Address',
      'City',
      'PIN code',
      'State',
      'State code',
      'GSTIN',
      'PAN',
      'Credit days',
      'Payment terms',
      ...(money
        ? ['Opening balance', 'Opening balance as of', 'Currency']
        : []),
      'Supplies',
      'Notes',
    ];
    const body = rows.map((s) => [
      s.code ?? '',
      s.name,
      s.status,
      s.contactPerson ?? '',
      s.phone ?? '',
      s.email ?? '',
      s.address ?? '',
      s.city ?? '',
      s.pincode ?? '',
      s.stateCode ? (findIndianState(s.stateCode)?.name ?? '') : '',
      s.stateCode ?? '',
      s.taxId ?? '',
      s.pan ?? '',
      s.creditDays ?? '',
      s.paymentTerms ?? '',
      ...(money
        ? [
            new Prisma.Decimal(s.openingBalance ?? 0).toFixed(2),
            s.openingBalanceOn
              ? s.openingBalanceOn.toISOString().slice(0, 10)
              : '',
            s.openingBalanceCurrency ?? '',
          ]
        : []),
      s.categories.join('; '),
      s.notes ?? '',
    ]);
    await this.prisma.auditLog.create({
      data: {
        businessId,
        userId: actor.userId,
        action: 'supplier.export',
        resource: 'supplier_export',
        details: { rows: body.length, status: opts.status ?? null } as object,
        ipAddress: actor.context?.ipAddress,
        userAgent: actor.context?.userAgent,
      },
    });
    return { csv: generateCsv(headers, body), rows: body.length };
  }

  /**
   * Delete only a supplier no PO or reorder rule names; otherwise 409 and
   * the client offers Archive. The FKs (ON DELETE RESTRICT) refuse it too.
   */
  async remove(
    businessId: string,
    id: string,
    actor: SupplierActor,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.supplier.findFirst({
        where: { id, businessId },
        select: { id: true, name: true },
      });
      if (!row) throw new NotFoundException('Supplier not found');
      // RX-04: a direct goods receipt names the supplier too.
      // RX-07: and a payment (an advance with no bill yet).
      const [pos, rules, receipts, payments] = await Promise.all([
        tx.purchaseOrder.count({ where: { businessId, supplierId: id } }),
        tx.autoReorderRule.count({ where: { businessId, supplierId: id } }),
        tx.purchaseReceipt.count({ where: { businessId, supplierId: id } }),
        tx.vendorPayment.count({ where: { businessId, supplierId: id } }),
      ]);
      if (pos + rules + receipts + payments > 0) {
        throw new ConflictException({
          code: 'SUPPLIER_HAS_PURCHASE_ORDERS',
          message:
            pos + rules + receipts === 0
              ? `${row.name} has ${payments} payment${payments === 1 ? '' : 's'} on record. Archive it instead.`
              : `${row.name} is on ${pos} purchase order${pos === 1 ? '' : 's'}${rules ? ' or a reorder rule' : ''}${receipts ? ` and ${receipts} goods receipt${receipts === 1 ? '' : 's'}` : ''}. Archive it instead.`,
          details: {
            purchaseOrders: pos,
            reorderRules: rules,
            goodsReceipts: receipts,
            vendorPayments: payments,
            supplier: row.name,
          },
        });
      }
      await tx.supplier
        .deleteMany({ where: { id, businessId } })
        .catch((err: unknown) => {
          // A PO named it after the count (the FK is RESTRICT).
          if ((err as { code?: string })?.code === 'P2003') {
            throw new ConflictException({
              code: 'SUPPLIER_HAS_PURCHASE_ORDERS',
              message: `${row.name} is now on a purchase order. Archive it instead.`,
              details: {
                purchaseOrders: 1,
                reorderRules: 0,
                supplier: row.name,
              },
            });
          }
          throw err;
        });
      // RX-29: a deleted supplier's opening payable leaves the books.
      await touchAccounting(tx, {
        businessId,
        docType: 'supplier_opening',
        docIds: [id],
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'DELETE',
          resource: 'supplier',
          resourceId: id,
          details: { name: row.name } as object,
          ipAddress: actor.context?.ipAddress,
          userAgent: actor.context?.userAgent,
        },
      });
    });
  }

  /**
   * An active supplier of this business (PO create/send, reorder rules), or
   * 400 `SUPPLIER_INVALID`.  An archived supplier already on a draft is left as
   * it is by the caller (INV-FR-19).
   */
  async assertUsable(
    db: Pick<Prisma.TransactionClient, 'supplier'>,
    businessId: string,
    supplierId: string,
  ): Promise<{ id: string; name: string }> {
    const s = await db.supplier.findFirst({
      where: { id: supplierId, businessId, status: 'active' },
      select: { id: true, name: true },
    });
    if (!s) {
      throw new BadRequestException({
        code: 'SUPPLIER_INVALID',
        message:
          'That supplier is archived or not on this business. Pick another.',
        details: { field: 'supplierId' },
      });
    }
    return s;
  }
}
