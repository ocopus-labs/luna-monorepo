import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  GoneException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CUSTOMER_STAFF_PAGE_SIZE,
  canSeeRevenue,
  maskPhoneLast4,
} from '@ocopus/domain';
import { REVENUE_PAYMENT_STATUSES } from 'src/lib/payments';
import { roundMoney } from 'src/lib/payments/order-payment.util';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
  zonedWallClockToUtc,
} from 'src/lib/common/utils/date.util';
import { PrismaService } from 'src/modules/prisma';
import {
  CreateCustomerDto,
  CustomerListQueryDto,
  UpdateCustomerDto,
} from './dto';
import type { CustomerStats } from './interfaces';
import {
  buildEncryptedCustomerPii,
  decryptCustomerPii,
  customerPhoneWhere,
  customerEmailWhere,
  resolveCustomerPhone,
  resolveCustomerPhoneOrThrow,
  type CustomerPiiInput,
} from 'src/lib/crypto';
import { CustomerConsentService, noticeHash } from './customer-consent.service';
import {
  customerIdsByPhone,
  importCustomers,
  type CustomerImportInput,
} from './customer-import';
import {
  EMPTY_AGGREGATE,
  isCustomerManager,
  loadCustomerAggregates,
  shapeListRow,
  type CustomerViewer,
} from './customer-view';
import {
  loadCustomerActivity,
  type CustomerActivity,
} from './customer-activity';

/** Rows the CSV export may hold before it refuses (413, never a silent cap). */
export const CUSTOMER_EXPORT_MAX_ROWS = 10_000;

/** 00:00 on the 1st of the current month, in the business timezone. */
export function startOfBusinessMonth(now: Date, timeZone: string): Date {
  const [y, m] = formatDateOnlyInTz(now, timeZone).split('-').map(Number);
  return zonedWallClockToUtc(y, m, 1, timeZone);
}

/** Statuses listed by default: erased is a filter, merged never shows. */
const LISTED = ['active', 'inactive'];

type SearchKind = 'name' | 'phone' | 'email' | 'partial_contact';

interface BusinessFacts {
  name: string;
  timezone: string;
  loyaltyOn: boolean;
}

@Injectable()
export class CustomerService {
  private readonly logger = new Logger(CustomerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly consents: CustomerConsentService,
  ) {}

  private buildPiiWriteData(fields: CustomerPiiInput): Record<string, unknown> {
    return buildEncryptedCustomerPii(fields);
  }

  private decryptCustomer<T extends Record<string, any>>(customer: T): T {
    return decryptCustomerPii(customer);
  }

  /** A record for a response: decrypted, without the blind indexes. */
  private publicRecord<T extends Record<string, any>>(customer: T) {
    const {
      phoneIndex: _p,
      emailIndex: _e,
      stripeCustomerId: _s,
      ...rest
    } = this.decryptCustomer(customer);
    return rest;
  }

  private async business(businessId: string): Promise<BusinessFacts> {
    const r = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { name: true, timezone: true, enabledFeatures: true },
    });
    return {
      name: r?.name ?? '',
      timezone:
        r?.timezone && isValidTimeZone(r.timezone)
          ? r.timezone
          : 'Asia/Kolkata',
      loyaltyOn: !!r?.enabledFeatures?.includes('loyalty'),
    };
  }

  private notFound(): never {
    throw new NotFoundException({
      code: 'CUSTOMER_NOT_FOUND',
      message: 'Customer not found',
    });
  }

  private phoneExists(customerId: string): never {
    throw new ConflictException({
      code: 'CUSTOMER_PHONE_EXISTS',
      message: 'A customer with this phone number already exists',
      details: { customerId },
    });
  }

  /**
   * Another live customer in this business with the same phone: the blind
   * index (E.164) when keyed, the plaintext E.164 column otherwise. Erased and
   * merged rows have no index, so they never match.
   */
  private async findDuplicateByPhone(
    businessId: string,
    phone: string,
    excludeId?: string,
  ) {
    const resolved = resolveCustomerPhone(phone);
    if (!resolved) return null;
    return this.prisma.customer.findFirst({
      where: {
        businessId,
        ...customerPhoneWhere(resolved),
        status: { in: LISTED },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true },
    });
  }

  /**
   * What a search term means (BE-CUS-12, D9). Contact details are matched
   * exactly through the blind index, never by prefix:
   *  - contains `@` → email (lowercased) → `email_index`;
   *  - parses as a phone → E.164 → `phone_index`;
   *  - digits that don't parse (a partial number) → nothing, flagged so the UI
   *    can say "Phone and email need the full number or address";
   *  - otherwise → name, case-insensitive substring.
   */
  searchWhere(term: string): {
    where: Prisma.CustomerWhereInput;
    kind: SearchKind;
  } {
    const t = term.trim();
    if (t.includes('@')) {
      const w = customerEmailWhere(t);
      return { where: w ?? { id: { in: [] } }, kind: 'email' };
    }
    const phone = resolveCustomerPhone(t);
    if (phone) return { where: customerPhoneWhere(phone), kind: 'phone' };
    if (/^[\d\s+()-]+$/.test(t) && /\d{3,}/.test(t.replace(/\D/g, ''))) {
      return { where: { id: { in: [] } }, kind: 'partial_contact' };
    }
    return {
      where: { name: { contains: t, mode: 'insensitive' } },
      kind: 'name',
    };
  }

  private listWhere(
    businessId: string,
    query: CustomerListQueryDto,
    manager: boolean,
    term?: string,
  ): { where: Prisma.CustomerWhereInput; kind: SearchKind | null } {
    const and: Prisma.CustomerWhereInput[] = [
      { businessId },
      query.status ? { status: query.status } : { status: { in: LISTED } },
    ];
    if (query.tag) and.push({ tags: { has: query.tag } });
    if (manager && query.consent) {
      if (query.consent === 'subscribed') {
        and.push({
          consents: { some: { channel: 'email', state: 'granted' } },
        });
      } else if (query.consent === 'unsubscribed') {
        and.push({
          consents: { some: { channel: 'email', state: 'unsubscribed' } },
        });
      } else {
        and.push({
          consents: {
            none: {
              channel: 'email',
              state: { in: ['granted', 'unsubscribed'] },
            },
          },
        });
      }
    }
    let kind: SearchKind | null = null;
    if (term && term.trim()) {
      const s = this.searchWhere(term);
      and.push(s.where);
      kind = s.kind;
    }
    return { where: { AND: and }, kind };
  }

  /**
   * The customers list (§5.1): one page of rows with server figures. STAFF
   * get masked contact details and at most 25 rows a page (D8, BE-CUS-23).
   */
  async list(
    businessId: string,
    query: CustomerListQueryDto,
    viewer: CustomerViewer,
    term?: string,
  ) {
    const manager = isCustomerManager(viewer.role);
    const cap = manager ? 100 : CUSTOMER_STAFF_PAGE_SIZE;
    const limit = Math.min(query.limit ?? 25, cap);
    const offset = query.offset ?? 0;
    const { where, kind } = this.listWhere(businessId, query, manager, term);
    const biz = await this.business(businessId);

    const [rows, total] = await Promise.all([
      this.prisma.customer.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
        skip: offset,
        select: {
          id: true,
          name: true,
          phone: true,
          email: true,
          phoneLast4: true,
          tags: true,
          status: true,
          createdAt: true,
          erasedAt: true,
        },
      }),
      this.prisma.customer.count({ where }),
    ]);
    const ids = rows.map((r) => r.id);
    const [aggregates, consents, loyalty] = await Promise.all([
      loadCustomerAggregates(this.prisma, businessId, ids),
      ids.length
        ? this.prisma.customerConsent.findMany({
            where: { businessId, customerId: { in: ids }, channel: 'email' },
            select: { customerId: true, state: true },
          })
        : Promise.resolve([]),
      biz.loyaltyOn && ids.length
        ? this.prisma.loyaltyAccount.findMany({
            where: { businessId, customerId: { in: ids } },
            select: {
              customerId: true,
              points: true,
              loyaltyTier: { select: { name: true } },
            },
          })
        : Promise.resolve([]),
    ]);
    const consentOf = new Map(consents.map((c) => [c.customerId, c.state]));
    const loyaltyOf = new Map(
      loyalty.map((l) => [
        l.customerId,
        { points: l.points, tierName: l.loyaltyTier?.name ?? null },
      ]),
    );

    return {
      customers: rows.map((r) =>
        shapeListRow(this.decryptCustomer(r), {
          manager,
          money: canSeeRevenue(viewer.role),
          aggregate: aggregates.get(r.id) ?? EMPTY_AGGREGATE,
          emailConsent: consentOf.get(r.id) ?? null,
          loyalty: biz.loyaltyOn
            ? (loyaltyOf.get(r.id) ?? { points: 0, tierName: null })
            : null,
        }),
      ),
      total,
      limit,
      offset,
      searchKind: kind,
      loyaltyOn: biz.loyaltyOn,
      contactMasked: !manager,
    };
  }

  async create(
    businessId: string,
    dto: CreateCustomerDto,
    viewer: CustomerViewer,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const phone = resolveCustomerPhoneOrThrow(dto.phone);
    const existing = await this.findDuplicateByPhone(businessId, phone.e164);
    if (existing) this.phoneExists(existing.id);

    const manager = isCustomerManager(viewer.role);
    const wantsConsent = dto.marketingConsent === true;
    const recordConsent = wantsConsent && manager && !!dto.email;
    const notice = recordConsent
      ? await this.consents.notice(businessId)
      : null;

    let customer;
    try {
      customer = await this.prisma.$transaction(async (tx) => {
        const created = await tx.customer.create({
          data: {
            businessId,
            name: dto.name,
            notes: dto.notes,
            tags: dto.tags || [],
            createdBy: viewer.userId,
            ...this.buildPiiWriteData({
              phone: phone.e164,
              email: dto.email,
              address: dto.address,
              taxId: dto.taxId,
            }),
          } as Prisma.CustomerUncheckedCreateInput,
        });

        if (recordConsent && notice) {
          await this.consents.applyChange(tx, {
            businessId,
            customerId: created.id,
            channel: 'email',
            to: 'granted',
            source: 'staff_in_person',
            noticeVersion: notice.version,
            noticeTextHash: noticeHash(notice.text),
            actorUserId: viewer.userId,
            actorRole: viewer.role,
          });
        }

        await tx.auditLog.create({
          data: {
            businessId,
            userId: viewer.userId,
            action: 'customer.create',
            resource: 'customer',
            resourceId: created.id,
            details: {
              fields: ['name', 'phone', 'email', 'address', 'taxId'].filter(
                (f) => (dto as any)[f],
              ),
              ...(recordConsent && { consent: 'email_granted' }),
              // A STAFF member ticked the consent box: not recorded (consent
              // writes are M+), but the attempt is on the record.
              ...(wantsConsent && !manager && { consentIgnored: 'role' }),
            } as object,
            ipAddress: context?.ipAddress,
            userAgent: context?.userAgent,
          },
        });

        return created;
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const again = await this.findDuplicateByPhone(businessId, phone.e164);
        this.phoneExists(again?.id ?? '');
      }
      throw err;
    }

    return {
      message: 'Customer created successfully',
      customer: this.publicRecord(customer),
      consentRecorded: recordConsent,
    };
  }

  /**
   * The MCP / legacy shape: decrypted rows. Merged and erased rows are never
   * returned; search follows the same exact-contact rules as the list.
   */
  async findAll(
    businessId: string,
    options?: {
      search?: string;
      status?: string;
      tags?: string[];
      limit?: number;
      offset?: number;
    },
  ) {
    const and: Prisma.CustomerWhereInput[] = [
      { businessId },
      options?.status && LISTED.includes(options.status)
        ? { status: options.status }
        : { status: { in: LISTED } },
    ];
    if (options?.search) and.push(this.searchWhere(options.search).where);
    if (options?.tags && options.tags.length > 0) {
      and.push({ tags: { hasSome: options.tags } });
    }
    const where = { AND: and };

    const [customers, total] = await Promise.all([
      this.prisma.customer.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: options?.limit || 25,
        skip: options?.offset || 0,
      }),
      this.prisma.customer.count({ where }),
    ]);

    return { customers: customers.map((c) => this.decryptCustomer(c)), total };
  }

  /** A row in this business or 404; a merged row is 410 with the survivor. */
  private async loadLive(businessId: string, customerId: string) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, businessId },
    });
    if (!customer) this.notFound();
    if (customer.status === 'merged') {
      throw new GoneException({
        code: 'CUSTOMER_MERGED',
        message: 'This customer was merged into another.',
        details: { mergedInto: customer.mergedIntoId },
      });
    }
    return customer;
  }

  /** MCP / legacy: the decrypted row. */
  async findById(businessId: string, customerId: string) {
    const customer = await this.loadLive(businessId, customerId);
    return { customer: this.decryptCustomer(customer) };
  }

  /**
   * The profile (§5.2): the decrypted record, figures, email consent and the
   * loyalty read. Opening it is audited (`customer.view`, id only, D8).
   */
  async profile(
    businessId: string,
    customerId: string,
    viewer: CustomerViewer,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const row = await this.loadLive(businessId, customerId);
    const biz = await this.business(businessId);
    const c = this.decryptCustomer(row);
    const erased = c.status === 'erased';
    const [aggregates, consent, account] = await Promise.all([
      loadCustomerAggregates(this.prisma, businessId, [c.id]),
      this.prisma.customerConsent.findFirst({
        where: { businessId, customerId: c.id, channel: 'email' },
      }),
      biz.loyaltyOn
        ? this.prisma.loyaltyAccount.findFirst({
            where: { businessId, customerId: c.id },
            select: {
              points: true,
              lifetimePoints: true,
              loyaltyTier: { select: { name: true } },
            },
          })
        : Promise.resolve(null),
    ]);
    await this.prisma.auditLog.create({
      data: {
        businessId,
        userId: viewer.userId,
        action: 'customer.view',
        resource: 'customer',
        resourceId: c.id,
        details: { role: viewer.role } as object,
        ipAddress: context?.ipAddress,
        userAgent: context?.userAgent,
      },
    });
    const agg = aggregates.get(c.id) ?? EMPTY_AGGREGATE;
    const money = canSeeRevenue(viewer.role);
    return {
      customer: {
        id: c.id,
        name: c.name,
        status: c.status,
        phone: erased ? null : c.phone,
        phoneMasked: erased ? '' : maskPhoneLast4(c.phoneLast4),
        email: erased ? null : c.email,
        address: erased ? null : (c.address ?? null),
        taxId: erased ? null : (c.taxId ?? null),
        tags: c.tags,
        notes: c.notes ?? null,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        erasedAt: c.erasedAt,
      },
      // Spend and average order are money figures: null unless the caller
      // may see revenue (STAFF see the visit count only).
      figures: {
        spendNet: money ? agg.spendNet : null,
        orders: agg.visits,
        avgOrder: money
          ? agg.visits
            ? roundMoney(agg.spendNet / agg.visits)
            : 0
          : null,
        lastVisitAt: agg.lastVisitAt,
        firstVisitAt: agg.firstVisitAt,
      },
      emailConsent: consent
        ? {
            state: consent.state,
            source: consent.source,
            updatedAt: consent.updatedAt,
          }
        : null,
      loyalty: biz.loyaltyOn
        ? {
            points: account?.points ?? 0,
            lifetimePoints: account?.lifetimePoints ?? 0,
            tierName: account?.loyaltyTier?.name ?? null,
          }
        : null,
      loyaltyOn: biz.loyaltyOn,
      canManage: isCustomerManager(viewer.role),
    };
  }

  /**
   * RX-16: E.164 → live customer id for the phones of an import batch that
   * exist here (blind index, as a single create's duplicate check).
   */
  findIdsByPhone(
    businessId: string,
    phonesE164: readonly string[],
  ): Promise<Map<string, string>> {
    return customerIdsByPhone(this.prisma, businessId, phonesE164);
  }

  /**
   * RX-16: create an import batch's new customers on the encrypted path
   * (`customer-import.ts`); returns E.164 → id for every row. Counts-only
   * audit, nothing logged.
   */
  importBatch(
    businessId: string,
    rows: readonly CustomerImportInput[],
    actor: { userId: string; ipAddress?: string; userAgent?: string },
  ): Promise<{ ids: Map<string, string>; created: number }> {
    return importCustomers(this.prisma, businessId, rows, actor);
  }

  /** POS lookup by phone (normalised exactly like the index, BE-CUS-12). */
  async findByPhone(businessId: string, phone: string) {
    const resolved = resolveCustomerPhoneOrThrow(phone);
    const customer = await this.prisma.customer.findFirst({
      where: {
        businessId,
        ...customerPhoneWhere(resolved),
        status: { in: LISTED },
      },
    });
    if (!customer) this.notFound();
    return { customer: this.decryptCustomer(customer) };
  }

  /**
   * The till's lookup (`POST …/lookup`): who has this number, as the narrow
   * shape the POS needs (id, name, the E.164 the cashier typed, masked
   * phone). The full record needs an opened profile, which is audited (D8);
   * the lookup is audited too, by id only.
   *
   * CQ-22: nobody with this number is a normal answer at the till (a new
   * guest), so it is `200 { customer: null }`, not a 404 the browser logs as
   * an error. The null says only "no live customer here with this number",
   * exactly what the 404 said: the same blind-index match, nothing about any
   * other data the business holds. Nothing is audited (no record was read).
   */
  async lookupByPhone(
    businessId: string,
    phone: string,
    viewer: CustomerViewer,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const resolved = resolveCustomerPhoneOrThrow(phone);
    const customer = await this.prisma.customer.findFirst({
      where: {
        businessId,
        ...customerPhoneWhere(resolved),
        status: { in: LISTED },
      },
      select: { id: true, name: true, status: true, phoneLast4: true },
    });
    if (!customer) return { customer: null };
    await this.prisma.auditLog.create({
      data: {
        businessId,
        userId: viewer.userId,
        action: 'customer.lookup',
        resource: 'customer',
        resourceId: customer.id,
        details: { role: viewer.role } as object,
        ipAddress: context?.ipAddress,
        userAgent: context?.userAgent,
      },
    });
    return {
      customer: {
        id: customer.id,
        name: customer.name,
        status: customer.status,
        phone: resolved.e164,
        phoneMasked: maskPhoneLast4(customer.phoneLast4),
      },
    };
  }

  /**
   * The profile's Orders section: the latest orders, no PII. Each order's
   * `total` is null unless `money` (STAFF see the orders, not what they cost).
   */
  async listOrders(
    businessId: string,
    customerId: string,
    limit = 10,
    money = false,
  ) {
    await this.loadLive(businessId, customerId);
    const where = { businessId, customerId, deletedAt: null };
    const [orders, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: Math.min(Math.max(limit, 1), 50),
        select: {
          id: true,
          orderNumber: true,
          // UI-4e: the bill's own number ("#23", the invoice) instead of the internal id.
          dailyNumber: true,
          invoiceNumber: true,
          orderType: true,
          status: true,
          paymentStatus: true,
          pricing: true,
          createdAt: true,
        },
      }),
      this.prisma.order.count({ where }),
    ]);
    return {
      orders: orders.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        dailyNumber: o.dailyNumber ?? null,
        invoiceNumber: o.invoiceNumber ?? null,
        orderType: o.orderType,
        status: o.status,
        paymentStatus: o.paymentStatus,
        total: money
          ? roundMoney(
              Number((o.pricing as { total?: unknown } | null)?.total ?? 0),
            )
          : null,
        createdAt: o.createdAt,
      })),
      total,
    };
  }

  /**
   * MCP: the decrypted record plus order stats (net of refunds). Without
   * `money` (STAFF) the spend is null and each order is reduced to what it
   * is, not what it cost: no pricing, payment or item prices.
   */
  async findWithOrders(businessId: string, customerId: string, money = false) {
    await this.loadLive(businessId, customerId);
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, businessId },
      include: {
        orders: {
          where: { businessId, deletedAt: null },
          orderBy: { createdAt: 'desc' },
          take: 50,
        },
      },
    });
    if (!customer) this.notFound();

    // Spend from the shared per-customer aggregate (the list and segments
    // read the same SQL), over the whole history, not the 50 orders below.
    const aggregate = (
      await loadCustomerAggregates(this.prisma, businessId, [customerId])
    ).get(customerId);
    const totalOrders = customer.orders.length;
    const totalSpent = money ? (aggregate?.spendNet ?? 0) : null;
    const lastOrder = customer.orders[0] || null;
    const decrypted = this.decryptCustomer(customer);

    return {
      customer: money
        ? decrypted
        : {
            ...decrypted,
            orders: customer.orders.map((o) => ({
              id: o.id,
              orderNumber: o.orderNumber,
              orderType: o.orderType,
              status: o.status,
              paymentStatus: o.paymentStatus,
              createdAt: o.createdAt,
            })),
          },
      orderStats: {
        totalOrders,
        totalSpent,
        lastOrderDate: lastOrder?.createdAt || null,
      },
    };
  }

  async update(
    businessId: string,
    customerId: string,
    dto: UpdateCustomerDto,
    viewer: CustomerViewer,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const existing = await this.loadLive(businessId, customerId);
    if (existing.status === 'erased') {
      throw new ConflictException({
        code: 'CUSTOMER_ERASED',
        message: 'This customer was erased and can no longer be edited.',
      });
    }

    // Erased and merged are reached only through erase/merge (M+), never by
    // editing a status (BE-CUS-15/17): refuse them here for every caller.
    if (dto.status !== undefined && !LISTED.includes(dto.status)) {
      throw new BadRequestException('Status must be active or inactive.');
    }

    let phoneE164: string | undefined;
    if (dto.phone !== undefined) {
      phoneE164 = resolveCustomerPhoneOrThrow(dto.phone).e164;
      const duplicate = await this.findDuplicateByPhone(
        businessId,
        phoneE164,
        customerId,
      );
      if (duplicate) this.phoneExists(duplicate.id);
    }

    let customer;
    try {
      customer = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.customer.update({
          where: { id: customerId, businessId },
          data: {
            ...(dto.name !== undefined && { name: dto.name }),
            ...(dto.notes !== undefined && { notes: dto.notes }),
            ...(dto.tags !== undefined && { tags: dto.tags }),
            ...(dto.status !== undefined && { status: dto.status }),
            // Re-encrypt changed PII and recompute blind indexes so an update
            // never downgrades an encrypted row to plaintext or desyncs search.
            ...this.buildPiiWriteData({
              ...(phoneE164 !== undefined && { phone: phoneE164 }),
              ...(dto.email !== undefined && { email: dto.email }),
              ...(dto.address !== undefined && { address: dto.address }),
              ...(dto.taxId !== undefined && { taxId: dto.taxId }),
            }),
          } as Prisma.CustomerUncheckedUpdateInput,
        });

        await tx.auditLog.create({
          data: {
            businessId,
            userId: viewer.userId,
            action: 'customer.update',
            resource: 'customer',
            resourceId: customerId,
            // Which fields changed, never the PII values themselves.
            details: { fieldsChanged: Object.keys(dto) } as object,
            ipAddress: context?.ipAddress,
            userAgent: context?.userAgent,
          },
        });

        return updated;
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002' &&
        phoneE164
      ) {
        const again = await this.findDuplicateByPhone(
          businessId,
          phoneE164,
          customerId,
        );
        this.phoneExists(again?.id ?? '');
      }
      throw err;
    }

    return {
      message: 'Customer updated successfully',
      customer: this.publicRecord(customer),
    };
  }

  /**
   * Hard delete, only for a customer with no history at all (D11,
   * BE-CUS-35): no orders, appointments, campaign recipients, referrals or
   * loyalty ledger. Anything else is 409 `CUSTOMER_HAS_ACTIVITY` → erase.
   */
  async delete(
    businessId: string,
    customerId: string,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const existing = await this.prisma.customer.findFirst({
      where: { id: customerId, businessId },
      select: { id: true },
    });
    if (!existing) this.notFound();

    const [
      orders,
      appointments,
      recipients,
      referrals,
      ledger,
      mergedFrom,
      consentEvents,
      receipts,
    ] = await Promise.all([
      this.prisma.order.count({ where: { businessId, customerId } }),
      this.prisma.appointment.count({ where: { businessId, customerId } }),
      this.prisma.campaignRecipient.count({
        where: { customerId, campaign: { businessId } },
      }),
      this.prisma.loyaltyReferral.count({
        where: {
          businessId,
          OR: [{ referrerId: customerId }, { referredCustomerId: customerId }],
        },
      }),
      this.prisma.loyaltyTransaction.count({
        where: { account: { businessId, customerId } },
      }),
      this.prisma.customer.count({
        where: { businessId, mergedIntoId: customerId },
      }),
      // Consent events are the DPDP §6(10) proof and cascade on delete,
      // so a customer with any consent history is erased, never deleted.
      this.prisma.customerConsentEvent.count({
        where: { businessId, customerId },
      }),
      // RX-31: payments against their account are accounting records.
      this.prisma.customerReceipt.count({
        where: { businessId, customerId },
      }),
    ]);
    if (
      orders +
        appointments +
        recipients +
        referrals +
        ledger +
        mergedFrom +
        consentEvents +
        receipts >
      0
    ) {
      throw new ConflictException({
        code: 'CUSTOMER_HAS_ACTIVITY',
        message:
          'This customer has history. Erase their personal data instead.',
        details: {
          orders,
          appointments,
          recipients,
          referrals,
          ledger,
          mergedFrom,
          consentEvents,
          receipts,
        },
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.customer.delete({ where: { id: customerId, businessId } });
      await tx.auditLog.create({
        data: {
          businessId,
          userId,
          action: 'customer.delete',
          resource: 'customer',
          resourceId: customerId,
          details: { deletedCustomer: true } as object,
          ipAddress: context?.ipAddress,
          userAgent: context?.userAgent,
        },
      });
    });

    return { message: 'Customer deleted successfully' };
  }

  /** Who comes back (UI-4e): counts only, so the figure strip's roles read it. */
  async getActivity(businessId: string): Promise<CustomerActivity> {
    const biz = await this.business(businessId);
    return loadCustomerActivity(this.prisma, businessId, biz.timezone);
  }

  /** The figure strip (§5.1); no PII, so ACCOUNTANT may read it. */
  async getStats(businessId: string): Promise<{ stats: CustomerStats }> {
    const biz = await this.business(businessId);
    const startOfMonth = startOfBusinessMonth(new Date(), biz.timezone);
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const live = { businessId, status: { in: LISTED } };

    const [
      active,
      inactive,
      newThisMonth,
      emailSubscribers,
      loyaltyMembers,
      retention,
      duplicates,
    ] = await Promise.all([
      this.prisma.customer.count({ where: { businessId, status: 'active' } }),
      this.prisma.customer.count({ where: { businessId, status: 'inactive' } }),
      this.prisma.customer.count({
        where: { ...live, createdAt: { gte: startOfMonth } },
      }),
      this.prisma.customerConsent.count({
        where: {
          businessId,
          channel: 'email',
          state: 'granted',
          customer: { status: { in: LISTED } },
        },
      }),
      biz.loyaltyOn
        ? this.prisma.loyaltyAccount.count({
            where: { businessId, customer: { status: { in: LISTED } } },
          })
        : Promise.resolve(null),
      this.prisma.$queryRaw<Array<{ with_orders: bigint; repeat: bigint }>>`
          SELECT COUNT(*) AS with_orders,
                 COUNT(*) FILTER (WHERE n > 1) AS repeat
          FROM (
            SELECT customer_id, COUNT(*) AS n
            FROM orders
            WHERE business_id = ${businessId}
              AND customer_id IS NOT NULL
              AND status = 'completed'
              AND deleted_at IS NULL
              AND created_at >= ${ninetyDaysAgo}
            GROUP BY customer_id
          ) t`,
      this.countDuplicatePairs(businessId),
    ]);
    const withOrders = Number(retention[0]?.with_orders ?? 0);
    const repeat = Number(retention[0]?.repeat ?? 0);

    return {
      stats: {
        total: active + inactive,
        active,
        inactive,
        newThisMonth,
        returning90dPct: withOrders
          ? Math.round((repeat / withOrders) * 100)
          : 0,
        emailSubscribers,
        loyaltyMembers,
        possibleDuplicates: duplicates,
      },
    };
  }

  /**
   * Possible duplicates (BE-CUS-17): live pairs sharing an email blind index,
   * or the same name (case/space-folded) and the same phone last four. Only
   * ids, names and last-4 come back: no decrypted contact.
   */
  async duplicates(businessId: string, limit = 50) {
    const rows = await this.prisma.$queryRaw<
      Array<{ a_id: string; b_id: string; reason: string }>
    >(this.duplicatePairsSql(businessId, Math.min(limit, 200)));
    const ids = [...new Set(rows.flatMap((r) => [r.a_id, r.b_id]))];
    const customers = ids.length
      ? await this.prisma.customer.findMany({
          where: { businessId, id: { in: ids } },
          select: { id: true, name: true, phoneLast4: true, createdAt: true },
        })
      : [];
    const byId = new Map(customers.map((c) => [c.id, c]));
    const view = (id: string) => {
      const c = byId.get(id);
      return c
        ? {
            id: c.id,
            name: c.name,
            phoneMasked: maskPhoneLast4(c.phoneLast4),
            createdAt: c.createdAt,
          }
        : null;
    };
    return {
      pairs: rows
        .map((r) => ({ a: view(r.a_id), b: view(r.b_id), reason: r.reason }))
        .filter((p) => p.a && p.b),
    };
  }

  /**
   * The pairs as two equality joins (a hash join each), not one self-join on
   * `email = email OR (last4 = last4 AND name = name)`: Postgres can only run
   * that OR as a nested loop, n² comparisons (31 s at 20k customers, UI-4e).
   * Same pairs and reasons: a pair sharing the email is `same_email` even when
   * name and last four also match, so the second branch leaves those out.
   */
  private duplicatePairsSql(businessId: string, limit: number | null) {
    return Prisma.sql`
      WITH live AS (
        SELECT id, email_index, phone_last4, lower(btrim(name)) AS nm, created_at
        FROM customers
        WHERE business_id = ${businessId}
          AND status IN ('active', 'inactive')
      ), pairs AS (
        SELECT a.id AS a_id, b.id AS b_id, a.created_at, 'same_email' AS reason
        FROM live a
        JOIN live b ON b.email_index = a.email_index AND b.id > a.id
        WHERE a.email_index IS NOT NULL
        UNION ALL
        SELECT a.id, b.id, a.created_at, 'same_name_phone_last4'
        FROM live a
        JOIN live b ON b.phone_last4 = a.phone_last4 AND b.nm = a.nm AND b.id > a.id
        WHERE a.phone_last4 IS NOT NULL
          AND (a.email_index IS NULL OR a.email_index IS DISTINCT FROM b.email_index)
      )
      SELECT a_id, b_id, reason FROM pairs
      ${limit ? Prisma.sql`ORDER BY created_at DESC LIMIT ${limit}` : Prisma.empty}`;
  }

  private async countDuplicatePairs(businessId: string): Promise<number> {
    const r = await this.prisma.$queryRaw<Array<{ n: bigint }>>(
      Prisma.sql`SELECT COUNT(*) AS n FROM (${this.duplicatePairsSql(businessId, null)}) t`,
    );
    return Number(r[0]?.n ?? 0);
  }

  /**
   * Insights (BE-CUS-37): spend net of refunds (the Finance revenue rule),
   * the month in the business timezone, and the top list by name only — no
   * phone (the list and profile carry contact details under their own rules).
   */
  async getCustomerInsights(businessId: string) {
    const biz = await this.business(businessId);
    const startOfMonth = startOfBusinessMonth(new Date(), biz.timezone);
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const live = { businessId, status: { in: LISTED } };

    const netPerCustomer = Prisma.sql`
      SELECT o.customer_id,
             COUNT(*) AS order_count,
             SUM(GREATEST(0, COALESCE((o.pricing->>'total')::numeric, 0) - COALESCE(r.credited, 0))) AS total,
             MAX(o.created_at) AS last_order_date
      FROM orders o
      LEFT JOIN LATERAL (
        SELECT SUM(COALESCE(rf.credit_note_amount, rf.amount)) AS credited
        FROM refunds rf
        JOIN payments p ON p.id = rf.payment_id
        WHERE p.order_id = o.id AND p.business_id = o.business_id
          AND p.deleted_at IS NULL AND rf.business_id = o.business_id
          AND rf.status = 'completed'
      ) r ON TRUE
      WHERE o.business_id = ${businessId}
        AND o.customer_id IS NOT NULL
        AND o.status = 'completed'
        AND o.payment_status IN (${Prisma.join([...REVENUE_PAYMENT_STATUSES])})
        AND o.deleted_at IS NULL
      GROUP BY o.customer_id`;

    const [totalCustomers, newThisMonth, clv, retention, top] =
      await Promise.all([
        this.prisma.customer.count({ where: live }),
        this.prisma.customer.count({
          where: { ...live, createdAt: { gte: startOfMonth } },
        }),
        this.prisma.$queryRaw<Array<{ avg_clv: unknown; max_clv: unknown }>>(
          Prisma.sql`SELECT AVG(t.total) AS avg_clv, MAX(t.total) AS max_clv FROM (${netPerCustomer}) t`,
        ),
        this.prisma.$queryRaw<Array<{ with_orders: bigint; repeat: bigint }>>`
        SELECT COUNT(*) AS with_orders, COUNT(*) FILTER (WHERE n > 1) AS repeat
        FROM (
          SELECT customer_id, COUNT(*) AS n FROM orders
          WHERE business_id = ${businessId} AND customer_id IS NOT NULL
            AND status = 'completed' AND deleted_at IS NULL
            AND created_at >= ${ninetyDaysAgo}
          GROUP BY customer_id
        ) t`,
        this.prisma.$queryRaw<
          Array<{
            id: string;
            name: string;
            order_count: bigint;
            total: unknown;
            last_order_date: Date;
          }>
        >(Prisma.sql`
        SELECT c.id, c.name, t.order_count, t.total, t.last_order_date
        FROM (${netPerCustomer}) t
        JOIN customers c ON c.id = t.customer_id AND c.business_id = ${businessId}
        WHERE c.status IN ('active', 'inactive')
        ORDER BY t.total DESC
        LIMIT 10`),
      ]);
    const withOrders = Number(retention[0]?.with_orders ?? 0);
    const repeat = Number(retention[0]?.repeat ?? 0);

    return {
      totalCustomers,
      newThisMonth,
      avgClv: roundMoney(Number(clv[0]?.avg_clv ?? 0)),
      maxClv: roundMoney(Number(clv[0]?.max_clv ?? 0)),
      retentionRate: withOrders ? Math.round((repeat / withOrders) * 100) : 0,
      repeatCustomers: repeat,
      topCustomers: top.map((c) => ({
        id: c.id,
        name: c.name,
        orderCount: Number(c.order_count),
        totalSpent: roundMoney(Number(c.total ?? 0)),
        lastOrderDate: c.last_order_date,
      })),
    };
  }

  /**
   * Rows for the M+ CSV (BE-CUS-36): every match or 413 `EXPORT_TOO_LARGE`
   * (never a silent cap), consent state and phone last-4 included, notes
   * left out (they belong to the per-customer DSR export). Audited.
   */
  async exportCsv(
    businessId: string,
    query: CustomerListQueryDto,
    viewer: CustomerViewer,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const { where } = this.listWhere(businessId, query, true);
    const rowCount = await this.prisma.customer.count({ where });
    if (rowCount > CUSTOMER_EXPORT_MAX_ROWS) {
      throw new PayloadTooLargeException({
        code: 'EXPORT_TOO_LARGE',
        message: `This export has ${rowCount} customers, more than the ${CUSTOMER_EXPORT_MAX_ROWS} one file can hold. Narrow the filters.`,
        details: { limit: CUSTOMER_EXPORT_MAX_ROWS, rows: rowCount },
      });
    }
    const customers = await this.prisma.customer.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        phone: true,
        email: true,
        phoneLast4: true,
        status: true,
        tags: true,
        createdAt: true,
        consents: {
          where: { channel: 'email' },
          select: { state: true },
        },
      },
    });
    await this.prisma.auditLog.create({
      data: {
        businessId,
        userId: viewer.userId,
        action: 'customer.export',
        resource: 'customer',
        details: {
          filters: {
            status: query.status ?? null,
            tag: query.tag ?? null,
            consent: query.consent ?? null,
          },
          rows: customers.length,
        } as object,
        ipAddress: context?.ipAddress,
        userAgent: context?.userAgent,
      },
    });
    return customers.map((c) => {
      const d = this.decryptCustomer(c);
      const erased = c.status === 'erased';
      return {
        name: d.name,
        phone: erased ? '' : d.phone,
        phoneLast4: c.phoneLast4 ?? '',
        email: erased ? '' : (d.email ?? ''),
        status: d.status,
        tags: d.tags,
        emailMarketing: c.consents[0]?.state ?? 'none',
        createdAt: d.createdAt,
      };
    });
  }
}
