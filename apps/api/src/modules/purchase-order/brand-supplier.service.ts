import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type BrandSupplier } from '@prisma/client';
import {
  BRAND_SUPPLIER_MAX,
  supplierCodeKey,
  type BrandSupplierSkipReason,
} from '@ocopus/domain';
import {
  FRANCHISE_ROLES,
  franchiseRoleSeesMoney,
  hqScope,
  recordFranchiseAudit,
  type HqOutlet,
} from 'src/lib/franchise';
import { TenantContext } from 'src/lib/tenant';
import { isUniqueViolation } from 'src/lib/common';
import { PrismaService } from 'src/modules/prisma';
import { franchiseCoverageRefusal, hqWritable } from 'src/lib/billing';
import {
  SupplierService,
  openSupplierBank,
  sealSupplierBank,
  supplierNameKey,
} from './supplier.service';
import type {
  BrandSupplierDto,
  BrandSupplierLinkDto,
  BrandSupplierOutletDto,
  BrandSupplierOutletResultDto,
  CreateBrandSupplierDto,
  UpdateBrandSupplierDto,
} from './dto/brand-supplier.dto';
import type { SupplierBankDetailsDto } from './dto/supplier.dto';
import {
  adoptVerdict,
  brandUpdateData,
  changedColumns,
  cleanName,
  editedFields,
  linkView,
  nameAndCodeOf,
  phoneOf,
  skip,
  skippedAt,
  type NameAndCode,
  type OutletOutcome,
} from './brand-supplier-steps';

type Tx = Prisma.TransactionClient;

/** How a push writes each outlet. */
interface SyncOptions {
  userId: string;
  /** Copy the brand's status too (a link, or an edit that changed it). */
  withStatus: boolean;
  /** Adopt or create when the outlet has no linked supplier yet (a link). */
  mayCreate: boolean;
}

/** One outlet's sync, inside its transaction. */
interface OutletSync extends SyncOptions {
  businessId: string;
  row: BrandSupplier;
  now: Date;
}

/** The outlet supplier a sync writes, and how it got there. */
interface SyncTarget {
  supplierId: string;
  status: 'synced' | 'adopted';
}

/** A brand supplier being written, and by whom. */
interface BrandKey {
  franchiseId: string;
  id: string;
  userId: string;
}

/** The outlet-supplier columns a brand supplier sets (its managed fields). */
export function brandSupplierColumns(b: BrandSupplier) {
  return {
    name: b.name,
    nameKey: b.nameKey,
    code: b.code,
    contactPerson: b.contactPerson,
    phone: b.phone,
    email: b.email,
    address: b.address,
    city: b.city,
    pincode: b.pincode,
    stateCode: b.stateCode,
    pan: b.pan,
    taxId: b.taxId,
    categories: b.categories,
    paymentTerms: b.paymentTerms,
    creditDays: b.creditDays,
    // The sealed envelope is copied as it is: the same key ring opens both.
    bankDetails: b.bankDetails,
    bankAccountLast4: b.bankAccountLast4,
  };
}

/** Why HQ writes nothing into this outlet's suppliers (null = it may). */
export function brandSupplierSkip(o: HqOutlet): BrandSupplierSkipReason | null {
  if (o.status !== 'active') return 'inactive';
  if (o.coverage !== 'covered') return 'not_covered';
  // A franchisee that shares only the console keeps its buying to itself.
  if (o.relation === 'franchisee' && o.hqAccess !== 'manager') {
    return 'console_access';
  }
  return null;
}

/** One outlet's write, one transaction. */
const OUTLET_TX = { timeout: 20_000, maxWait: 10_000 } as const;

/**
 * RX-51 brand supplier master (HQ › Suppliers). The brand keeps one list of
 * suppliers; linking one into an outlet creates (or adopts, by name or
 * GSTIN) that outlet's own `suppliers` row and marks it linked. The outlet
 * row keeps its own payables, bills, payments, opening balance, notes and
 * status: the brand master is a template + link, never a shared ledger.
 *
 * Every brand edit bumps `version` and is copied to each linked outlet the
 * caller may write to (`BRAND_SUPPLIER_MANAGED_FIELDS`, bank details as the
 * same sealed envelope). An outlet where the copy can't land (another of its
 * suppliers has that name or code) keeps the older version and shows as
 * out of date until HQ links it again.
 *
 * Tenant model: `brand_suppliers` is keyed by franchise (not a tenant
 * table). Outlets come only from the caller's `hqScope` (ids in a body are
 * intersected, never trusted). Each outlet is written in its own tenant
 * scope and transaction (one outlet's failure never rolls another back),
 * with a tenant audit row there and one franchise audit row per call.
 * Reads: any member (bank last 4 only for roles that see money); writes:
 * the franchise owner behind the RX-36 write gate. Franchisee outlets with
 * console-only access, outlets not on Enterprise and closed outlets are
 * skipped with a reason.
 */
@Injectable()
export class BrandSupplierService {
  private readonly logger = new Logger(BrandSupplierService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ── Views ──────────────────────────────────────────────────────────

  private static view(
    b: BrandSupplier,
    money: boolean,
    links: BrandSupplierLinkDto[],
  ): BrandSupplierDto {
    return {
      id: b.id,
      name: b.name,
      code: b.code ?? null,
      contactPerson: b.contactPerson ?? null,
      phone: b.phone ?? null,
      email: b.email ?? null,
      address: b.address ?? null,
      city: b.city ?? null,
      pincode: b.pincode ?? null,
      stateCode: b.stateCode ?? null,
      categories: b.categories,
      paymentTerms: b.paymentTerms ?? null,
      creditDays: b.creditDays ?? null,
      taxId: b.taxId ?? null,
      pan: b.pan ?? null,
      bankAccountLast4: money ? (b.bankAccountLast4 ?? null) : null,
      notes: b.notes ?? null,
      status: b.status === 'inactive' ? 'inactive' : 'active',
      version: b.version,
      links,
      createdAt: b.createdAt.toISOString(),
      updatedAt: b.updatedAt.toISOString(),
    };
  }

  private static outletView(o: HqOutlet): BrandSupplierOutletDto {
    const reason = brandSupplierSkip(o);
    return {
      businessId: o.businessId,
      name: o.name,
      kind: o.kind === 'warehouse' ? 'warehouse' : 'store',
      eligible: reason === null,
      reason,
    };
  }

  /** The linked outlet suppliers of these brand rows, in the scope's outlets. */
  private async linksOf(
    rows: readonly BrandSupplier[],
    outlets: readonly HqOutlet[],
  ): Promise<Map<string, BrandSupplierLinkDto[]>> {
    const out = new Map<string, BrandSupplierLinkDto[]>();
    if (!rows.length || !outlets.length) return out;
    const names = new Map(outlets.map((o) => [o.businessId, o.name]));
    const version = new Map(rows.map((r) => [r.id, r.version]));
    // Several outlets' rows: only the scope's ids, only these brand rows.
    const linked = await TenantContext.runCrossTenant(() =>
      this.prisma.supplier.findMany({
        where: {
          businessId: { in: outlets.map((o) => o.businessId) },
          brandSupplierId: { in: rows.map((r) => r.id) },
        },
        select: {
          id: true,
          businessId: true,
          brandSupplierId: true,
          brandVersion: true,
          brandSyncedAt: true,
        },
      }),
    );
    for (const s of linked) {
      if (!s.brandSupplierId) continue;
      const list = out.get(s.brandSupplierId) ?? [];
      list.push(
        linkView(s, {
          outletName: names.get(s.businessId) ?? '',
          brandVersion: version.get(s.brandSupplierId) ?? 0,
        }),
      );
      out.set(s.brandSupplierId, list);
    }
    for (const list of out.values()) {
      list.sort((a, b) => a.outletName.localeCompare(b.outletName));
    }
    return out;
  }

  private async findRow(key: { franchiseId: string; id: string }) {
    const row = await this.prisma.brandSupplier.findFirst({
      where: { id: key.id, franchiseId: key.franchiseId },
    });
    if (!row) throw BrandSupplierService.notFound();
    return row;
  }

  private static notFound() {
    return new NotFoundException({
      code: 'SUPPLIER_BRAND_NOT_FOUND',
      message: 'That brand supplier wasn’t found.',
    });
  }

  async list(
    franchiseId: string,
    userId: string,
    opts: { q?: string; status?: string; limit: number; offset: number },
  ) {
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      roles: FRANCHISE_ROLES.MEMBER,
    });
    const money = franchiseRoleSeesMoney(scope.role);
    const q = opts.q?.trim();
    const where: Prisma.BrandSupplierWhereInput = {
      franchiseId,
      ...(opts.status && { status: opts.status }),
      ...(q && {
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { code: { contains: q.toUpperCase() } },
          { taxId: { contains: q.toUpperCase() } },
          { contactPerson: { contains: q, mode: 'insensitive' } },
        ],
      }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.brandSupplier.findMany({
        where,
        orderBy: [{ status: 'asc' }, { name: 'asc' }],
        take: opts.limit,
        skip: opts.offset,
      }),
      this.prisma.brandSupplier.count({ where }),
    ]);
    const links = await this.linksOf(rows, scope.outlets);
    const canEdit =
      scope.role === 'franchise_owner' && scope.coverage.writable === true;
    return {
      suppliers: rows.map((r) =>
        BrandSupplierService.view(r, money, links.get(r.id) ?? []),
      ),
      total,
      outlets: scope.outlets.map((o) => BrandSupplierService.outletView(o)),
      canEdit,
    };
  }

  async get(
    franchiseId: string,
    id: string,
    userId: string,
  ): Promise<BrandSupplierDto> {
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      roles: FRANCHISE_ROLES.MEMBER,
    });
    const row = await this.findRow({ franchiseId, id });
    const links = await this.linksOf([row], scope.outlets);
    return BrandSupplierService.view(
      row,
      franchiseRoleSeesMoney(scope.role),
      links.get(row.id) ?? [],
    );
  }

  /** Full bank details (owner only), audited without the value. */
  async bankDetails(
    franchiseId: string,
    id: string,
    userId: string,
  ): Promise<SupplierBankDetailsDto | null> {
    await hqScope(this.prisma, franchiseId, userId, {
      roles: FRANCHISE_ROLES.OWNER,
    });
    const row = await this.findRow({ franchiseId, id });
    const bank = openSupplierBank(row.bankDetails);
    await recordFranchiseAudit(this.prisma, {
      franchiseId,
      actorUserId: userId,
      action: 'franchise.supplier_bank_viewed',
      targetType: 'brand_supplier',
      targetId: id,
      details: { found: !!bank },
    });
    return bank;
  }

  // ── Writes ─────────────────────────────────────────────────────────

  /**
   * The franchise owner, and HQ writable (RX-36: at least one active outlet
   * covered; with franchisees, covered by Enterprise; grace is read-only), as
   * `assertHqWritable`.
   */
  private async assertOwnerWritable(by: {
    franchiseId: string;
    userId: string;
  }) {
    const scope = await hqScope(this.prisma, by.franchiseId, by.userId, {
      roles: FRANCHISE_ROLES.OWNER,
      activeOnly: true,
    });
    // Pricing v4 H1: a brand with franchisees writes for them too, so it
    // needs an Enterprise (franchise-scope) outlet; else a covered company
    // outlet (Growth+) is enough.
    const network = scope.outlets.some((o) => !o.companyOutlet);
    const coverage = scope.outlets.map((o) => ({
      state: o.coverage,
      scope: o.coverageScope,
    }));
    if (!hqWritable(coverage, network)) {
      throw franchiseCoverageRefusal(
        scope.outlets.map((o) => ({
          businessId: o.businessId,
          name: o.name,
          state: o.coverage,
          graceUntil: o.graceUntil,
        })),
        { network },
      );
    }
  }

  /** Which brand unique key a write hit: the code when another row has it. */
  private async clashOf(clash: {
    franchiseId: string;
    name: string;
    code: string | null | undefined;
    exceptId?: string;
  }): Promise<ConflictException> {
    const { franchiseId, name, code, exceptId } = clash;
    if (code) {
      const hit = await this.prisma.brandSupplier.findFirst({
        where: {
          franchiseId,
          code,
          ...(exceptId && { id: { not: exceptId } }),
        },
        select: { id: true },
      });
      if (hit) {
        return new ConflictException({
          code: 'SUPPLIER_CODE_TAKEN',
          message: `Another brand supplier already has the code ${code}.`,
          details: { field: 'code', code },
        });
      }
    }
    return new ConflictException({
      code: 'SUPPLIER_NAME_TAKEN',
      message: `The brand already has a supplier named ${name}.`,
      details: { field: 'name', supplier: name },
    });
  }

  async create(
    franchiseId: string,
    dto: CreateBrandSupplierDto,
    userId: string,
  ): Promise<BrandSupplierDto> {
    await this.assertOwnerWritable({ franchiseId, userId });
    SupplierService.checkTaxId(dto.taxId);
    const identity = SupplierService.identity(dto);
    const name = cleanName(dto.name);
    const code = supplierCodeKey(dto.code);
    const count = await this.prisma.brandSupplier.count({
      where: { franchiseId },
    });
    if (count >= BRAND_SUPPLIER_MAX) {
      throw new ConflictException({
        code: 'SUPPLIER_INVALID',
        message: `A brand keeps up to ${BRAND_SUPPLIER_MAX} suppliers. Archive old ones instead of adding more.`,
        details: { field: 'name', limit: BRAND_SUPPLIER_MAX },
      });
    }
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const created = await tx.brandSupplier.create({
          data: {
            franchiseId,
            name,
            nameKey: supplierNameKey(name),
            code,
            contactPerson: dto.contactPerson ?? null,
            phone: phoneOf(dto.phone) ?? null,
            email: dto.email?.toLowerCase() ?? null,
            address: dto.address ?? null,
            city: dto.city ?? null,
            pincode: dto.pincode ?? null,
            stateCode: identity.stateCode ?? null,
            pan: identity.pan ?? null,
            taxId: dto.taxId ?? null,
            categories: [...new Set(dto.categories ?? [])],
            paymentTerms: dto.paymentTerms ?? null,
            creditDays: dto.creditDays ?? null,
            ...sealSupplierBank(dto.bank ?? null),
            notes: dto.notes ?? null,
            status: dto.status ?? 'active',
            createdBy: userId,
          },
        });
        await recordFranchiseAudit(tx, {
          franchiseId,
          actorUserId: userId,
          action: 'franchise.supplier_created',
          targetType: 'brand_supplier',
          targetId: created.id,
          details: { bank: !!dto.bank, hasCode: !!code },
        });
        return created;
      });
      return BrandSupplierService.view(row, true, []);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw await this.clashOf({ franchiseId, name, code });
      }
      throw err;
    }
  }

  /**
   * Edit the brand row (version + 1) and copy it to every linked outlet the
   * caller may write to. Returns what happened at each linked outlet.
   */
  async update(
    franchiseId: string,
    id: string,
    dto: UpdateBrandSupplierDto,
    userId: string,
  ): Promise<{
    supplier: BrandSupplierDto;
    results: BrandSupplierOutletResultDto[];
  }> {
    await this.assertOwnerWritable({ franchiseId, userId });
    SupplierService.checkTaxId(dto.taxId);
    const edit = nameAndCodeOf(dto);
    const key: BrandKey = { franchiseId, id, userId };
    let saved: { row: BrandSupplier; statusChanged: boolean };
    try {
      saved = await this.prisma.$transaction((tx) =>
        this.updateRowInTx(tx, key, dto, edit),
      );
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw await this.clashOf({
          franchiseId,
          name: edit.name ?? '',
          code: edit.code,
          exceptId: id,
        });
      }
      throw err;
    }
    return this.pushEdit(key, saved);
  }

  /** The brand row's edit under its row lock (version + 1), audited. */
  private async updateRowInTx(
    tx: Tx,
    key: BrandKey,
    dto: UpdateBrandSupplierDto,
    edit: NameAndCode,
  ): Promise<{ row: BrandSupplier; statusChanged: boolean }> {
    const { franchiseId, id, userId } = key;
    await tx.$queryRaw`SELECT "id" FROM "brand_suppliers"
      WHERE "franchise_id" = ${franchiseId} AND "id" = ${id} FOR UPDATE`;
    const before = await tx.brandSupplier.findFirst({
      where: { id, franchiseId },
    });
    if (!before) throw BrandSupplierService.notFound();
    const identity = SupplierService.identity(dto, before);
    const statusChanged =
      dto.status !== undefined && dto.status !== before.status;
    const data = brandUpdateData(dto, { ...edit, identity });
    await tx.brandSupplier.updateMany({
      where: { id, franchiseId },
      data,
    });
    const after = await tx.brandSupplier.findFirst({
      where: { id, franchiseId },
    });
    await recordFranchiseAudit(tx, {
      franchiseId,
      actorUserId: userId,
      action: 'franchise.supplier_updated',
      targetType: 'brand_supplier',
      targetId: id,
      details: {
        version: after!.version,
        fields: editedFields(data),
        ...(statusChanged && { status: dto.status }),
      },
    });
    return { row: after!, statusChanged };
  }

  /** Copy a saved edit to every linked outlet the caller may write to. */
  private async pushEdit(
    key: BrandKey,
    saved: { row: BrandSupplier; statusChanged: boolean },
  ): Promise<{
    supplier: BrandSupplierDto;
    results: BrandSupplierOutletResultDto[];
  }> {
    const { franchiseId, id, userId } = key;
    const { row } = saved;
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      roles: FRANCHISE_ROLES.OWNER,
    });
    const linkedAt = await TenantContext.runCrossTenant(() =>
      this.prisma.supplier.findMany({
        where: { businessId: { in: scope.ids }, brandSupplierId: id },
        select: { businessId: true },
      }),
    );
    const targets = scope.outlets.filter((o) =>
      linkedAt.some((l) => l.businessId === o.businessId),
    );
    const results = await this.pushTo(targets, row, {
      userId,
      withStatus: saved.statusChanged,
      mayCreate: false,
    });
    const links = await this.linksOf([row], scope.outlets);
    return {
      supplier: BrandSupplierService.view(row, true, links.get(id) ?? []),
      results,
    };
  }

  /** Link (or re-sync) the brand supplier into these outlets. */
  async link(
    franchiseId: string,
    id: string,
    businessIds: readonly string[],
    userId: string,
  ): Promise<{
    supplier: BrandSupplierDto;
    results: BrandSupplierOutletResultDto[];
  }> {
    await this.assertOwnerWritable({ franchiseId, userId });
    const row = await this.findRow({ franchiseId, id });
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      roles: FRANCHISE_ROLES.OWNER,
      businessIds,
    });
    const results = await this.pushTo(scope.outlets, row, {
      userId,
      withStatus: true,
      mayCreate: true,
    });
    await recordFranchiseAudit(this.prisma, {
      franchiseId,
      actorUserId: userId,
      action: 'franchise.supplier_linked',
      targetType: 'brand_supplier',
      targetId: id,
      businessId: results.length === 1 ? results[0].businessId : null,
      details: {
        version: row.version,
        linked: results
          .filter((r) => r.status !== 'skipped')
          .map((r) => r.businessId),
        skipped: results
          .filter((r) => r.status === 'skipped')
          .map((r) => r.businessId),
      },
    }).catch((e: unknown) =>
      this.logger.error(
        `Franchise audit row franchise.supplier_linked for ${franchiseId} failed: ${(e as Error).message}`,
      ),
    );
    const all = await hqScope(this.prisma, franchiseId, userId, {
      roles: FRANCHISE_ROLES.OWNER,
    });
    const links = await this.linksOf([row], all.outlets);
    return {
      supplier: BrandSupplierService.view(row, true, links.get(id) ?? []),
      results,
    };
  }

  /**
   * Unlink one outlet: its supplier stays, as an outlet-only one (its
   * payables untouched); the brand's later edits no longer reach it.
   */
  async unlink(
    franchiseId: string,
    id: string,
    businessId: string,
    userId: string,
  ): Promise<BrandSupplierOutletResultDto> {
    await this.assertOwnerWritable({ franchiseId, userId });
    await this.findRow({ franchiseId, id });
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      roles: FRANCHISE_ROLES.OWNER,
      businessIds: [businessId],
    });
    const o = scope.byId.get(businessId);
    if (!o) {
      throw new NotFoundException('That outlet isn’t linked to this supplier.');
    }
    // A console-only franchisee, a closed or uncovered outlet: HQ writes
    // nothing there (its own supplier stops following the brand anyway, see
    // `SupplierService.brandLinkLive`).
    const skipped = brandSupplierSkip(o);
    if (skipped) return skippedAt(o, skipped);
    const result = await this.inOutlet(o, async () =>
      this.prisma.$transaction(
        (tx) =>
          BrandSupplierService.unlinkInTx(tx, { franchiseId, id, userId }, o),
        OUTLET_TX,
      ),
    );
    if (!result) {
      throw new NotFoundException('That outlet isn’t linked to this supplier.');
    }
    await recordFranchiseAudit(this.prisma, {
      franchiseId,
      actorUserId: userId,
      action: 'franchise.supplier_unlinked',
      targetType: 'brand_supplier',
      targetId: id,
      businessId,
      details: {},
    }).catch((e: unknown) =>
      this.logger.error(
        `Franchise audit row franchise.supplier_unlinked for ${franchiseId} failed: ${(e as Error).message}`,
      ),
    );
    return {
      businessId,
      name: o.name,
      status: 'unlinked',
      reason: null,
      supplierId: result,
    };
  }

  /** The outlet's linked supplier stops following the brand (its id, or null). */
  private static async unlinkInTx(
    tx: Tx,
    key: BrandKey,
    o: HqOutlet,
  ): Promise<string | null> {
    const { franchiseId, id, userId } = key;
    const { businessId } = o;
    const s = await tx.supplier.findFirst({
      where: { businessId, brandSupplierId: id },
      select: { id: true },
    });
    if (!s) return null;
    await tx.supplier.updateMany({
      where: { id: s.id, businessId },
      data: { brandSupplierId: null, brandVersion: null },
    });
    await tx.auditLog.create({
      data: {
        businessId,
        userId,
        action: 'supplier.brand_unlinked',
        resource: 'supplier',
        resourceId: s.id,
        details: { brandSupplierId: id, franchiseId } as object,
      },
    });
    return s.id;
  }

  /**
   * Delete a brand supplier (owner, write gate). Every linked outlet
   * supplier becomes an outlet-only one (FK ON DELETE SET NULL): its
   * payables, bills and details stay with the outlet, which can then edit
   * or delete them itself. The erasure route for a supplier contact's
   * request at brand level.
   */
  async remove(franchiseId: string, id: string, userId: string): Promise<void> {
    await this.assertOwnerWritable({ franchiseId, userId });
    await this.prisma.$transaction(async (tx) => {
      const gone = await tx.brandSupplier.deleteMany({
        where: { id, franchiseId },
      });
      if (gone.count !== 1) throw BrandSupplierService.notFound();
      await recordFranchiseAudit(tx, {
        franchiseId,
        actorUserId: userId,
        action: 'franchise.supplier_deleted',
        targetType: 'brand_supplier',
        targetId: id,
        details: {},
      });
    });
  }

  // ── Per outlet ─────────────────────────────────────────────────────

  /** Run `fn` in this outlet's own tenant scope (the caller's context kept). */
  private inOutlet<T>(o: HqOutlet, fn: () => Promise<T>): Promise<T> {
    return TenantContext.run(
      { ...TenantContext.get(), businessId: o.businessId, crossTenant: false },
      fn,
    );
  }

  private async pushTo(
    outlets: readonly HqOutlet[],
    row: BrandSupplier,
    opts: SyncOptions,
  ): Promise<BrandSupplierOutletResultDto[]> {
    const out: BrandSupplierOutletResultDto[] = [];
    for (const o of outlets) {
      out.push(await this.pushOne(o, row, opts));
    }
    return out;
  }

  /** One outlet of a push: skipped with a reason, or synced in its scope. */
  private async pushOne(
    o: HqOutlet,
    row: BrandSupplier,
    opts: SyncOptions,
  ): Promise<BrandSupplierOutletResultDto> {
    const reason = brandSupplierSkip(o);
    if (reason) return skippedAt(o, reason);
    try {
      const r = await this.inOutlet(o, () => this.syncOutlet(o, row, opts));
      return { ...r, name: o.name };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      return skippedAt(o, await this.clashReason(o, row));
    }
  }

  /** Which unique key a failed copy hit at the outlet. */
  private async clashReason(
    o: HqOutlet,
    row: BrandSupplier,
  ): Promise<BrandSupplierSkipReason> {
    const { businessId } = o;
    if (row.code) {
      const hit = await this.prisma.supplier.findFirst({
        where: {
          businessId,
          code: row.code,
          NOT: { brandSupplierId: row.id },
        },
        select: { id: true },
      });
      if (hit) return 'code_taken';
    }
    return 'name_taken';
  }

  /**
   * One outlet: re-sync its linked supplier, else adopt its supplier with
   * the same name or GSTIN, else create one (`mayCreate`). A name match with
   * a different GSTIN (or a GSTIN on another name) is a conflict, left alone.
   */
  private async syncOutlet(
    o: HqOutlet,
    row: BrandSupplier,
    opts: SyncOptions,
  ): Promise<OutletOutcome> {
    const { businessId } = o;
    return this.prisma.$transaction(async (tx) => {
      const sync: OutletSync = { ...opts, businessId, row, now: new Date() };
      const target = await BrandSupplierService.syncTarget(tx, sync);
      if ('outcome' in target) return target.outcome;
      if ('create' in target) {
        return BrandSupplierService.createLinked(tx, sync);
      }
      return BrandSupplierService.copyInto(tx, sync, target);
    }, OUTLET_TX);
  }

  /**
   * Which outlet supplier the sync writes: the linked one (locked; nothing
   * to do when it has this version), else the one it adopts, else a new
   * one (`create`), or an outcome that ends the sync here.
   */
  private static async syncTarget(
    tx: Tx,
    sync: OutletSync,
  ): Promise<SyncTarget | { create: true } | { outcome: OutletOutcome }> {
    const { businessId, row } = sync;
    const linked = await tx.supplier.findFirst({
      where: { businessId, brandSupplierId: row.id },
      select: { id: true, brandVersion: true },
    });
    if (linked) {
      await tx.$queryRaw`SELECT "id" FROM "suppliers"
        WHERE "business_id" = ${businessId} AND "id" = ${linked.id} FOR UPDATE`;
      if ((linked.brandVersion ?? 0) >= row.version) {
        return { outcome: unchanged({ businessId, supplierId: linked.id }) };
      }
      return { supplierId: linked.id, status: 'synced' };
    }
    if (!sync.mayCreate) {
      return { outcome: unchanged({ businessId, supplierId: null }) };
    }
    return BrandSupplierService.adoptTarget(tx, sync);
  }

  /** The outlet's own supplier with the brand's name or GSTIN, if one fits. */
  private static async adoptTarget(
    tx: Tx,
    sync: OutletSync,
  ): Promise<SyncTarget | { create: true } | { outcome: OutletOutcome }> {
    const { businessId, row } = sync;
    const candidates = await tx.supplier.findMany({
      where: {
        businessId,
        OR: [
          { nameKey: row.nameKey },
          ...(row.taxId ? [{ taxId: row.taxId }] : []),
        ],
      },
      select: {
        id: true,
        nameKey: true,
        taxId: true,
        brandSupplierId: true,
      },
      take: 3,
    });
    const verdict = adoptVerdict(candidates, row);
    if ('skip' in verdict) return { outcome: skip(businessId, verdict.skip) };
    if ('create' in verdict) return verdict;
    return { supplierId: verdict.adopt, status: 'adopted' };
  }

  /** A new outlet supplier from the brand row, linked, audited. */
  private static async createLinked(
    tx: Tx,
    sync: OutletSync,
  ): Promise<OutletOutcome> {
    const { businessId, row, userId } = sync;
    const created = await tx.supplier.create({
      data: {
        businessId,
        ...brandSupplierColumns(row),
        status: row.status,
        createdBy: userId,
        brandSupplierId: row.id,
        brandVersion: row.version,
        brandSyncedAt: sync.now,
      },
      select: { id: true },
    });
    await tx.auditLog.create({
      data: {
        businessId,
        userId,
        action: 'supplier.brand_linked',
        resource: 'supplier',
        resourceId: created.id,
        details: {
          brandSupplierId: row.id,
          franchiseId: row.franchiseId,
          version: row.version,
          created: true,
        } as object,
      },
    });
    return {
      businessId,
      status: 'created',
      reason: null,
      supplierId: created.id,
    };
  }

  /**
   * Copy the brand's managed columns onto the target (code clash: skipped),
   * audited with the names of the columns it replaced.
   */
  private static async copyInto(
    tx: Tx,
    sync: OutletSync,
    target: SyncTarget,
  ): Promise<OutletOutcome> {
    const { businessId, row, userId } = sync;
    const { supplierId, status } = target;
    if (await BrandSupplierService.codeClashAt(tx, sync, target)) {
      return skip(businessId, 'code_taken');
    }
    const before = await tx.supplier.findFirst({
      where: { id: supplierId, businessId },
    });
    const data = BrandSupplierService.copyData(row, target, before);
    const changed = before ? changedColumns(before, data) : [];
    await tx.supplier.updateMany({
      where: { id: supplierId, businessId },
      data: {
        ...data,
        ...(sync.withStatus && { status: row.status }),
        brandSupplierId: row.id,
        brandVersion: row.version,
        brandSyncedAt: sync.now,
      },
    });
    const adopted = status === 'adopted';
    await tx.auditLog.create({
      data: {
        businessId,
        userId,
        action: adopted ? 'supplier.brand_linked' : 'supplier.brand_synced',
        resource: 'supplier',
        resourceId: supplierId,
        details: {
          brandSupplierId: row.id,
          franchiseId: row.franchiseId,
          version: row.version,
          adopted,
          // Names only: which of the outlet's details the brand replaced.
          fields: changed,
        } as object,
      },
    });
    return { businessId, status, reason: null, supplierId };
  }

  /** Another of the outlet's suppliers already has the brand's code. */
  private static async codeClashAt(
    tx: Tx,
    sync: OutletSync,
    target: SyncTarget,
  ): Promise<boolean> {
    const { businessId, row } = sync;
    const { supplierId } = target;
    if (!row.code) return false;
    const codeClash = await tx.supplier.findFirst({
      where: { businessId, code: row.code, id: { not: supplierId } },
      select: { id: true },
    });
    return !!codeClash;
  }

  /**
   * The managed columns to write. Adopting the outlet's own supplier keeps
   * its bank details when the brand has none (a brand removal still reaches
   * linked copies).
   */
  private static copyData(
    row: BrandSupplier,
    target: SyncTarget,
    before: {
      bankDetails: string | null;
      bankAccountLast4: string | null;
    } | null,
  ) {
    const keepBank = target.status === 'adopted' && !row.bankDetails;
    return {
      ...brandSupplierColumns(row),
      ...(keepBank && {
        bankDetails: before?.bankDetails ?? null,
        bankAccountLast4: before?.bankAccountLast4 ?? null,
      }),
    };
  }
}

function unchanged(at: {
  businessId: string;
  supplierId: string | null;
}): OutletOutcome {
  return {
    businessId: at.businessId,
    status: 'unchanged',
    reason: null,
    supplierId: at.supplierId,
  };
}
