import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, Supplier } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { validateRegistrationNumber } from 'src/modules/tax';
import { isUniqueViolation } from 'src/lib/common/utils/idempotency.util';
import { normalizePhone } from 'src/lib/common/utils/phone.util';
import type {
  CreateSupplierDto,
  SupplierDto,
  UpdateSupplierDto,
} from './dto/supplier.dto';

export interface SupplierActor {
  userId: string;
  context?: { ipAddress?: string; userAgent?: string };
}

/** Trimmed, whitespace collapsed, case-folded: the uniqueness key (Q22). */
export function supplierNameKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Suppliers (PRD 09 §5.2, BE-21, BE-INV-18). Every query is scoped by
 * `restaurantId`; names are unique per business ignoring case and spacing
 * (409 `SUPPLIER_NAME_TAKEN`); a supplier named on a PO or reorder rule can
 * only be archived (409 `SUPPLIER_HAS_PURCHASE_ORDERS`). Contacts are
 * business data, not end-customer PII, so they are stored in plaintext.
 */
@Injectable()
export class SupplierService {
  constructor(private readonly prisma: PrismaService) {}

  private static view(
    s: Supplier & { _count?: { purchaseOrders: number } },
  ): SupplierDto {
    return {
      id: s.id,
      name: s.name,
      contactPerson: s.contactPerson,
      phone: s.phone,
      email: s.email,
      address: s.address,
      categories: s.categories,
      paymentTerms: s.paymentTerms,
      taxId: s.taxId,
      notes: s.notes,
      status: s.status === 'inactive' ? 'inactive' : 'active',
      purchaseOrderCount: s._count?.purchaseOrders ?? 0,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
    };
  }

  /** GSTIN at launch (India only); the validator is chosen by regime. */
  private static checkTaxId(taxId: string | null | undefined) {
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

  async list(
    restaurantId: string,
    opts: { q?: string; status?: string; limit: number; offset: number },
  ) {
    const q = opts.q?.trim();
    const where: Prisma.SupplierWhereInput = {
      restaurantId,
      ...(opts.status && { status: opts.status }),
      ...(q && {
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { contactPerson: { contains: q, mode: 'insensitive' } },
          { phone: { contains: q } },
        ],
      }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.supplier.findMany({
        where,
        include: {
          _count: {
            select: { purchaseOrders: { where: { restaurantId } } },
          },
        },
        orderBy: [{ status: 'asc' }, { name: 'asc' }],
        take: opts.limit,
        skip: opts.offset,
      }),
      this.prisma.supplier.count({ where }),
    ]);
    return { suppliers: rows.map((r) => SupplierService.view(r)), total };
  }

  async get(restaurantId: string, id: string): Promise<SupplierDto> {
    const row = await this.prisma.supplier.findFirst({
      where: { id, restaurantId },
      include: {
        _count: { select: { purchaseOrders: { where: { restaurantId } } } },
      },
    });
    if (!row) throw new NotFoundException('Supplier not found');
    return SupplierService.view(row);
  }

  async create(
    restaurantId: string,
    dto: CreateSupplierDto,
    actor: SupplierActor,
  ): Promise<SupplierDto> {
    SupplierService.checkTaxId(dto.taxId);
    const name = dto.name.trim().replace(/\s+/g, ' ');
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const created = await tx.supplier.create({
          data: {
            restaurantId,
            name,
            nameKey: supplierNameKey(name),
            contactPerson: dto.contactPerson ?? null,
            phone: SupplierService.phoneOf(dto.phone) ?? null,
            email: dto.email?.toLowerCase() ?? null,
            address: dto.address ?? null,
            categories: [...new Set(dto.categories ?? [])],
            paymentTerms: dto.paymentTerms ?? null,
            taxId: dto.taxId ?? null,
            notes: dto.notes ?? null,
            status: dto.status ?? 'active',
            createdBy: actor.userId,
          },
        });
        await tx.auditLog.create({
          data: {
            restaurantId,
            userId: actor.userId,
            action: 'CREATE',
            resource: 'supplier',
            resourceId: created.id,
            details: { name } as object,
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
        return created;
      });
      return SupplierService.view(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw SupplierService.taken(name);
      throw err;
    }
  }

  async update(
    restaurantId: string,
    id: string,
    dto: UpdateSupplierDto,
    actor: SupplierActor,
  ): Promise<SupplierDto> {
    SupplierService.checkTaxId(dto.taxId);
    const name =
      dto.name !== undefined ? dto.name.trim().replace(/\s+/g, ' ') : undefined;
    try {
      await this.prisma.$transaction(async (tx) => {
        const before = await tx.supplier.findFirst({
          where: { id, restaurantId },
        });
        if (!before) throw new NotFoundException('Supplier not found');
        const data: Prisma.SupplierUpdateManyMutationInput = {
          ...(name !== undefined && { name, nameKey: supplierNameKey(name) }),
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
          ...(dto.categories !== undefined && {
            categories: [...new Set(dto.categories)],
          }),
          ...(dto.paymentTerms !== undefined && {
            paymentTerms: dto.paymentTerms,
          }),
          ...(dto.taxId !== undefined && { taxId: dto.taxId }),
          ...(dto.notes !== undefined && { notes: dto.notes }),
          ...(dto.status !== undefined && { status: dto.status }),
        };
        await tx.supplier.updateMany({ where: { id, restaurantId }, data });
        const changed = Object.keys(data).filter((k) => k !== 'nameKey');
        await tx.auditLog.create({
          data: {
            restaurantId,
            userId: actor.userId,
            action:
              dto.status && dto.status !== before.status
                ? dto.status === 'inactive'
                  ? 'supplier.archived'
                  : 'supplier.restored'
                : 'UPDATE',
            resource: 'supplier',
            resourceId: id,
            details: { name: name ?? before.name, fields: changed } as object,
            ipAddress: actor.context?.ipAddress,
            userAgent: actor.context?.userAgent,
          },
        });
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw SupplierService.taken(name ?? '');
      throw err;
    }
    return this.get(restaurantId, id);
  }

  /**
   * Delete only a supplier no PO or reorder rule names; otherwise 409 and
   * the client offers Archive. The FKs (ON DELETE RESTRICT) refuse it too.
   */
  async remove(
    restaurantId: string,
    id: string,
    actor: SupplierActor,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.supplier.findFirst({
        where: { id, restaurantId },
        select: { id: true, name: true },
      });
      if (!row) throw new NotFoundException('Supplier not found');
      const [pos, rules] = await Promise.all([
        tx.purchaseOrder.count({ where: { restaurantId, supplierId: id } }),
        tx.autoReorderRule.count({ where: { restaurantId, supplierId: id } }),
      ]);
      if (pos + rules > 0) {
        throw new ConflictException({
          code: 'SUPPLIER_HAS_PURCHASE_ORDERS',
          message: `${row.name} is on ${pos} purchase order${pos === 1 ? '' : 's'}${rules ? ' or a reorder rule' : ''}. Archive it instead.`,
          details: {
            purchaseOrders: pos,
            reorderRules: rules,
            supplier: row.name,
          },
        });
      }
      await tx.supplier
        .deleteMany({ where: { id, restaurantId } })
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
      await tx.auditLog.create({
        data: {
          restaurantId,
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
    restaurantId: string,
    supplierId: string,
  ): Promise<{ id: string; name: string }> {
    const s = await db.supplier.findFirst({
      where: { id: supplierId, restaurantId, status: 'active' },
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
