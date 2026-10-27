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
import { isUniqueViolation, normalizePhone } from 'src/lib/common';
import { PrismaService } from 'src/modules/prisma';
import { franchiseCoverageRefusal } from 'src/lib/billing';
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

type OutletOutcome = Omit<BrandSupplierOutletResultDto, 'name'>;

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
      list.push({
        businessId: s.businessId,
        outletName: names.get(s.businessId) ?? '',
        supplierId: s.id,
        state:
          (s.brandVersion ?? 0) >= (version.get(s.brandSupplierId) ?? 0)
            ? 'in_sync'
            : 'out_of_date',
        syncedAt: s.brandSyncedAt?.toISOString() ?? null,
      });
      out.set(s.brandSupplierId, list);
    }
    for (const list of out.values()) {
      list.sort((a, b) => a.outletName.localeCompare(b.outletName));
    }
    return out;
  }

  private async findRow(franchiseId: string, id: string) {
    const row = await this.prisma.brandSupplier.findFirst({
      where: { id, franchiseId },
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
    const row = await this.findRow(franchiseId, id);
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
    const row = await this.findRow(franchiseId, id);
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
   * covered by Enterprise; grace is read-only), as `assertHqWritable`.
   */
  private async assertOwnerWritable(franchiseId: string, userId: string) {
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      roles: FRANCHISE_ROLES.OWNER,
      activeOnly: true,
    });
    if (!scope.outlets.some((o) => o.coverage === 'covered')) {
      throw franchiseCoverageRefusal(
        scope.outlets.map((o) => ({
          businessId: o.businessId,
          name: o.name,
          state: o.coverage,
          graceUntil: o.graceUntil,
        })),
      );
    }
  }

  private static taken(name: string) {
    return new ConflictException({
      code: 'SUPPLIER_NAME_TAKEN',
      message: `The brand already has a supplier named ${name}.`,
      details: { field: 'name', supplier: name },
    });
  }

  private static codeTaken(code: string) {
    return new ConflictException({
      code: 'SUPPLIER_CODE_TAKEN',
      message: `Another brand supplier already has the code ${code}.`,
      details: { field: 'code', code },
    });
  }

  private async clashOf(
    franchiseId: string,
    name: string,
    code: string | null | undefined,
    exceptId?: string,
  ): Promise<ConflictException> {
    if (code) {
      const hit = await this.prisma.brandSupplier.findFirst({
        where: {
          franchiseId,
          code,
          ...(exceptId && { id: { not: exceptId } }),
        },
        select: { id: true },
      });
      if (hit) return BrandSupplierService.codeTaken(code);
    }
    return BrandSupplierService.taken(name);
  }

  async create(
    franchiseId: string,
    dto: CreateBrandSupplierDto,
    userId: string,
  ): Promise<BrandSupplierDto> {
    await this.assertOwnerWritable(franchiseId, userId);
    SupplierService.checkTaxId(dto.taxId);
    const identity = SupplierService.identity(dto);
    const name = dto.name.trim().replace(/\s+/g, ' ');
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
        throw await this.clashOf(franchiseId, name, code);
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
    await this.assertOwnerWritable(franchiseId, userId);
    SupplierService.checkTaxId(dto.taxId);
    const name =
      dto.name !== undefined ? dto.name.trim().replace(/\s+/g, ' ') : undefined;
    const code = dto.code !== undefined ? supplierCodeKey(dto.code) : undefined;
    let row: BrandSupplier;
    let statusChanged = false;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "brand_suppliers"
          WHERE "franchise_id" = ${franchiseId} AND "id" = ${id} FOR UPDATE`;
        const before = await tx.brandSupplier.findFirst({
          where: { id, franchiseId },
        });
        if (!before) throw BrandSupplierService.notFound();
        const identity = SupplierService.identity(dto, before);
        statusChanged =
          dto.status !== undefined && dto.status !== before.status;
        const data: Prisma.BrandSupplierUpdateManyMutationInput = {
          ...(name !== undefined && { name, nameKey: supplierNameKey(name) }),
          ...(code !== undefined && { code }),
          ...(dto.contactPerson !== undefined && {
            contactPerson: dto.contactPerson,
          }),
          ...(dto.phone !== undefined && { phone: phoneOf(dto.phone) }),
          ...(dto.email !== undefined && {
            email: dto.email?.toLowerCase() ?? null,
          }),
          ...(dto.address !== undefined && { address: dto.address }),
          ...(dto.city !== undefined && { city: dto.city }),
          ...(dto.pincode !== undefined && { pincode: dto.pincode }),
          ...identity,
          ...(dto.taxId !== undefined && { taxId: dto.taxId }),
          ...(dto.categories !== undefined && {
            categories: [...new Set(dto.categories)],
          }),
          ...(dto.paymentTerms !== undefined && {
            paymentTerms: dto.paymentTerms,
          }),
          ...(dto.creditDays !== undefined && { creditDays: dto.creditDays }),
          ...(dto.bank !== undefined && sealSupplierBank(dto.bank)),
          ...(dto.notes !== undefined && { notes: dto.notes }),
          ...(dto.status !== undefined && { status: dto.status }),
          version: { increment: 1 },
        };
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
            fields: Object.keys(data)
              .filter((k) => k !== 'version' && k !== 'nameKey')
              .map((k) =>
                k === 'bankDetails' || k === 'bankAccountLast4' ? 'bank' : k,
              )
              .filter((k, i, a) => a.indexOf(k) === i),
            ...(statusChanged && { status: dto.status }),
          },
        });
        return after!;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw await this.clashOf(franchiseId, name ?? '', code, id);
      }
      throw err;
    }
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
    const results = await this.pushTo(
      targets,
      row,
      userId,
      statusChanged,
      false,
    );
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
    await this.assertOwnerWritable(franchiseId, userId);
    const row = await this.findRow(franchiseId, id);
    const scope = await hqScope(this.prisma, franchiseId, userId, {
      roles: FRANCHISE_ROLES.OWNER,
      businessIds,
    });
    const results = await this.pushTo(scope.outlets, row, userId, true, true);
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
    await this.assertOwnerWritable(franchiseId, userId);
    await this.findRow(franchiseId, id);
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
    if (skipped) {
      return {
        businessId,
        name: o.name,
        status: 'skipped',
        reason: skipped,
        supplierId: null,
      };
    }
    const result = await this.inOutlet(o, async () =>
      this.prisma.$transaction(async (tx) => {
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
      }, OUTLET_TX),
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

  /**
   * Delete a brand supplier (owner, write gate). Every linked outlet
   * supplier becomes an outlet-only one (FK ON DELETE SET NULL): its
   * payables, bills and details stay with the outlet, which can then edit
   * or delete them itself. The erasure route for a supplier contact's
   * request at brand level.
   */
  async remove(franchiseId: string, id: string, userId: string): Promise<void> {
    await this.assertOwnerWritable(franchiseId, userId);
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
    userId: string,
    withStatus: boolean,
    mayCreate: boolean,
  ): Promise<BrandSupplierOutletResultDto[]> {
    const out: BrandSupplierOutletResultDto[] = [];
    for (const o of outlets) {
      const reason = brandSupplierSkip(o);
      if (reason) {
        out.push({
          businessId: o.businessId,
          name: o.name,
          status: 'skipped',
          reason,
          supplierId: null,
        });
        continue;
      }
      try {
        const r = await this.inOutlet(o, () =>
          this.syncOutlet(o.businessId, row, userId, withStatus, mayCreate),
        );
        out.push({ ...r, name: o.name });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        out.push({
          businessId: o.businessId,
          name: o.name,
          status: 'skipped',
          reason: await this.clashReason(o.businessId, row),
          supplierId: null,
        });
      }
    }
    return out;
  }

  /** Which unique key a failed copy hit at the outlet. */
  private async clashReason(
    businessId: string,
    row: BrandSupplier,
  ): Promise<BrandSupplierSkipReason> {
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
    businessId: string,
    row: BrandSupplier,
    userId: string,
    withStatus: boolean,
    mayCreate: boolean,
  ): Promise<OutletOutcome> {
    return this.prisma.$transaction(async (tx) => {
      const cols = brandSupplierColumns(row);
      const now = new Date();
      const linked = await tx.supplier.findFirst({
        where: { businessId, brandSupplierId: row.id },
        select: { id: true, brandVersion: true },
      });
      let supplierId: string;
      let status: OutletOutcome['status'];
      if (linked) {
        await tx.$queryRaw`SELECT "id" FROM "suppliers"
          WHERE "business_id" = ${businessId} AND "id" = ${linked.id} FOR UPDATE`;
        if ((linked.brandVersion ?? 0) >= row.version) {
          return {
            businessId,
            status: 'unchanged',
            reason: null,
            supplierId: linked.id,
          };
        }
        supplierId = linked.id;
        status = 'synced';
      } else {
        if (!mayCreate) {
          return {
            businessId,
            status: 'unchanged',
            reason: null,
            supplierId: null,
          };
        }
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
        if (candidates.length > 1) {
          return skip(businessId, 'conflict');
        }
        const hit = candidates[0];
        if (hit) {
          if (hit.brandSupplierId) return skip(businessId, 'name_taken');
          const gstinDiffers =
            !!hit.taxId && !!row.taxId && hit.taxId !== row.taxId;
          if (gstinDiffers) return skip(businessId, 'conflict');
          supplierId = hit.id;
          status = 'adopted';
        } else {
          const created = await tx.supplier.create({
            data: {
              businessId,
              ...cols,
              status: row.status,
              createdBy: userId,
              brandSupplierId: row.id,
              brandVersion: row.version,
              brandSyncedAt: now,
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
      }
      if (row.code) {
        const codeClash = await tx.supplier.findFirst({
          where: { businessId, code: row.code, id: { not: supplierId } },
          select: { id: true },
        });
        if (codeClash) return skip(businessId, 'code_taken');
      }
      const before = await tx.supplier.findFirst({
        where: { id: supplierId, businessId },
      });
      // Adopting the outlet's own supplier keeps its bank details when the
      // brand has none (a brand removal still reaches linked copies).
      const keepBank = status === 'adopted' && !row.bankDetails;
      const data = {
        ...cols,
        ...(keepBank && {
          bankDetails: before?.bankDetails ?? null,
          bankAccountLast4: before?.bankAccountLast4 ?? null,
        }),
      };
      const changed = before ? changedColumns(before, data) : [];
      await tx.supplier.updateMany({
        where: { id: supplierId, businessId },
        data: {
          ...data,
          ...(withStatus && { status: row.status }),
          brandSupplierId: row.id,
          brandVersion: row.version,
          brandSyncedAt: now,
        },
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId,
          action:
            status === 'adopted'
              ? 'supplier.brand_linked'
              : 'supplier.brand_synced',
          resource: 'supplier',
          resourceId: supplierId,
          details: {
            brandSupplierId: row.id,
            franchiseId: row.franchiseId,
            version: row.version,
            adopted: status === 'adopted',
            // Names only: which of the outlet's details the brand replaced.
            fields: changed,
          } as object,
        },
      });
      return { businessId, status, reason: null, supplierId };
    }, OUTLET_TX);
  }
}

function skip(
  businessId: string,
  reason: BrandSupplierSkipReason,
): OutletOutcome {
  return { businessId, status: 'skipped', reason, supplierId: null };
}

/** The managed columns whose value `data` changes (bank reported once). */
function changedColumns(
  before: Record<string, unknown>,
  data: Record<string, unknown>,
): string[] {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(data)) {
    if (k === 'nameKey') continue;
    const was = before[k];
    const same = Array.isArray(v)
      ? JSON.stringify([...v].sort()) ===
        JSON.stringify([...((was as unknown[]) ?? [])].sort())
      : (was ?? null) === (v ?? null);
    if (!same) {
      out.add(k === 'bankDetails' || k === 'bankAccountLast4' ? 'bank' : k);
    }
  }
  return [...out];
}

function phoneOf(phone: string | null | undefined) {
  if (phone == null) return phone;
  return normalizePhone(phone) ?? phone;
}
