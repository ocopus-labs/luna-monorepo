import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { REVENUE_PAYMENT_STATUSES, netRevenueByOrder } from 'src/lib/payments';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CreateCustomerDto, UpdateCustomerDto } from './dto';
import type { CustomerStats } from './interfaces';
import {
  decryptField,
  blindIndex,
  isEncryptionEnabled,
  buildEncryptedCustomerPii,
  decryptCustomerPii,
  customerPhoneIndex,
  type CustomerPiiInput,
} from 'src/lib/crypto';

@Injectable()
export class CustomerService {
  private readonly logger = new Logger(CustomerService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Build the encrypted write payload for a customer's PII fields plus the
   * deterministic blind indexes used for search/dedup. Only keys present in
   * `fields` are written, so this works for both create and partial update.
   * With encryption disabled (dev, no key) values pass through as plaintext.
   */
  private buildPiiWriteData(fields: CustomerPiiInput): Record<string, unknown> {
    return buildEncryptedCustomerPii(fields);
  }

  /**
   * Decrypt a customer row's PII back to plaintext for API responses. Safe on
   * legacy plaintext rows and when encryption is disabled (values pass through).
   */
  private decryptCustomer<T extends Record<string, any>>(customer: T): T {
    return decryptCustomerPii(customer);
  }

  /**
   * Find an existing customer with the same phone in a business, keyed by the
   * blind index when encrypted (the encrypted `phone` column is not usable for
   * equality). Optionally excludes a row (for update self-checks).
   */
  private async findDuplicateByPhone(
    businessId: string,
    phone: string,
    excludeId?: string,
  ) {
    const idx = customerPhoneIndex(phone);
    if (idx) {
      return this.prisma.customer.findFirst({
        where: {
          restaurantId: businessId,
          phoneIndex: idx,
          ...(excludeId ? { id: { not: excludeId } } : {}),
        },
      });
    }
    const found = await this.prisma.customer.findUnique({
      where: { restaurantId_phone: { restaurantId: businessId, phone } },
    });
    return found && found.id !== excludeId ? found : null;
  }

  /** Build the search `OR` clause, using blind-index equality when encrypted. */
  private buildSearchOr(search: string): Record<string, unknown>[] {
    if (isEncryptionEnabled()) {
      const idx = blindIndex(search);
      // Encrypted phone/email only support exact match via their blind index.
      return [
        { name: { contains: search, mode: 'insensitive' } },
        ...(idx ? [{ phoneIndex: idx }, { emailIndex: idx }] : []),
      ];
    }
    return [
      { name: { contains: search, mode: 'insensitive' } },
      { phone: { contains: search } },
      { email: { contains: search, mode: 'insensitive' } },
    ];
  }

  async create(
    businessId: string,
    dto: CreateCustomerDto,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    // Check phone uniqueness within this business (blind index when encrypted).
    const existing = await this.findDuplicateByPhone(businessId, dto.phone);

    if (existing) {
      throw new ConflictException(
        'A customer with this phone number already exists',
      );
    }

    let customer;
    try {
      customer = await this.prisma.$transaction(async (tx) => {
        const created = await tx.customer.create({
          data: {
            restaurantId: businessId,
            name: dto.name,
            notes: dto.notes,
            tags: dto.tags || [],
            createdBy: userId,
            ...this.buildPiiWriteData({
              phone: dto.phone,
              email: dto.email,
              address: dto.address,
              taxId: dto.taxId,
            }),
          } as Prisma.CustomerUncheckedCreateInput,
        });

        await tx.auditLog.create({
          data: {
            restaurantId: businessId,
            userId,
            action: 'customer.create',
            resource: 'customer',
            resourceId: created.id,
            details: {
              fields: ['name', 'phone', 'email', 'address', 'taxId'].filter(
                (f) => (dto as any)[f],
              ),
            } as object,
            ipAddress: context?.ipAddress,
            userAgent: context?.userAgent,
          },
        });

        return created;
      });
    } catch (err) {
      // Race: a concurrent create slipped past the pre-check and hit the
      // unique (restaurantId, phone / phoneIndex) constraint at the DB layer.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new ConflictException(
          'A customer with this phone number already exists',
        );
      }
      throw err;
    }

    return {
      message: 'Customer created successfully',
      customer: this.decryptCustomer(customer),
    };
  }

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
    const where: Record<string, unknown> = { restaurantId: businessId };

    if (options?.status) {
      where.status = options.status;
    }

    if (options?.search) {
      where.OR = this.buildSearchOr(options.search);
    }

    if (options?.tags && options.tags.length > 0) {
      where.tags = { hasSome: options.tags };
    }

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

  async findById(businessId: string, customerId: string) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, restaurantId: businessId },
    });

    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    return { customer: this.decryptCustomer(customer) };
  }

  async findByPhone(businessId: string, phone: string) {
    let customer;

    // Use blind index search when encryption is enabled
    const idx = isEncryptionEnabled() ? blindIndex(phone) : '';
    if (idx) {
      customer = await this.prisma.customer.findFirst({
        where: { restaurantId: businessId, phoneIndex: idx },
      });
    } else {
      customer = await this.prisma.customer.findUnique({
        where: { restaurantId_phone: { restaurantId: businessId, phone } },
      });
    }

    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    return { customer: this.decryptCustomer(customer) };
  }

  async findWithOrders(businessId: string, customerId: string) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, restaurantId: businessId },
      include: {
        orders: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'desc' },
          take: 50,
        },
      },
    });

    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    // Calculate order stats. Lifetime value uses the shared revenue rule:
    // completed orders that are paid or partially refunded, net of completed
    // refunds' credit-note value (fully refunded orders count 0).
    const totalOrders = customer.orders.length;
    const revenueOrders = customer.orders.filter(
      (o) =>
        o.status === 'completed' &&
        (REVENUE_PAYMENT_STATUSES as readonly string[]).includes(
          o.paymentStatus,
        ),
    );
    const refunds = revenueOrders.length
      ? await this.prisma.refund.findMany({
          where: {
            restaurantId: businessId,
            status: 'completed',
            payment: { orderId: { in: revenueOrders.map((o) => o.id) } },
          },
          select: {
            amount: true,
            creditNoteAmount: true,
            payment: { select: { orderId: true } },
          },
        })
      : [];
    const net = netRevenueByOrder(revenueOrders, refunds);
    const totalSpent =
      Math.round(
        revenueOrders.reduce((sum, o) => sum + (net.get(o.id) ?? 0), 0) * 100,
      ) / 100;
    const lastOrder = customer.orders[0] || null;

    return {
      customer: this.decryptCustomer(customer),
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
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const existing = await this.prisma.customer.findFirst({
      where: { id: customerId, restaurantId: businessId },
    });

    if (!existing) {
      throw new NotFoundException('Customer not found');
    }

    // Compare against the DECRYPTED stored phone — `existing.phone` is
    // ciphertext when encryption is on, so a raw comparison always differs.
    const existingPhone = this.decryptCustomer(existing).phone;
    if (dto.phone && dto.phone !== existingPhone) {
      const duplicate = await this.findDuplicateByPhone(
        businessId,
        dto.phone,
        customerId,
      );
      if (duplicate) {
        throw new ConflictException(
          'A customer with this phone number already exists',
        );
      }
    }

    const customer = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.customer.update({
        where: { id: customerId },
        data: {
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.notes !== undefined && { notes: dto.notes }),
          ...(dto.tags !== undefined && { tags: dto.tags }),
          ...(dto.status !== undefined && { status: dto.status }),
          // Re-encrypt changed PII and recompute blind indexes so an update
          // never downgrades an encrypted row to plaintext or desyncs search.
          ...this.buildPiiWriteData({
            ...(dto.phone !== undefined && { phone: dto.phone }),
            ...(dto.email !== undefined && { email: dto.email }),
            ...(dto.address !== undefined && { address: dto.address }),
            ...(dto.taxId !== undefined && { taxId: dto.taxId }),
          }),
        } as Prisma.CustomerUncheckedUpdateInput,
      });

      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId,
          action: 'customer.update',
          resource: 'customer',
          resourceId: customerId,
          // Log which fields changed, never the PII values themselves.
          details: { fieldsChanged: Object.keys(dto) } as object,
          ipAddress: context?.ipAddress,
          userAgent: context?.userAgent,
        },
      });

      return updated;
    });

    return {
      message: 'Customer updated successfully',
      customer: this.decryptCustomer(customer),
    };
  }

  async delete(
    businessId: string,
    customerId: string,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const existing = await this.prisma.customer.findFirst({
      where: { id: customerId, restaurantId: businessId },
    });

    if (!existing) {
      throw new NotFoundException('Customer not found');
    }

    // Check if customer has orders
    const orderCount = await this.prisma.order.count({
      where: { customerId, deletedAt: null },
    });

    if (orderCount > 0) {
      throw new BadRequestException(
        `Cannot delete customer with ${orderCount} order(s). Set status to inactive instead.`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.customer.delete({ where: { id: customerId } });

      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId,
          action: 'customer.delete',
          resource: 'customer',
          resourceId: customerId,
          // Don't copy PII into the audit log (resourceId identifies the row).
          details: { deletedCustomer: true } as object,
          ipAddress: context?.ipAddress,
          userAgent: context?.userAgent,
        },
      });
    });

    return { message: 'Customer deleted successfully' };
  }

  async getStats(businessId: string): Promise<{ stats: CustomerStats }> {
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const [total, active, inactive, newThisMonth] = await Promise.all([
      this.prisma.customer.count({ where: { restaurantId: businessId } }),
      this.prisma.customer.count({
        where: { restaurantId: businessId, status: 'active' },
      }),
      this.prisma.customer.count({
        where: { restaurantId: businessId, status: 'inactive' },
      }),
      this.prisma.customer.count({
        where: { restaurantId: businessId, createdAt: { gte: startOfMonth } },
      }),
    ]);

    return {
      stats: { total, active, inactive, newThisMonth },
    };
  }

  async getCustomerInsights(businessId: string) {
    // 1. Total customers
    const totalCustomers = await this.prisma.customer.count({
      where: { restaurantId: businessId },
    });

    // 2. New customers this month
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);
    const newThisMonth = await this.prisma.customer.count({
      where: { restaurantId: businessId, createdAt: { gte: startOfMonth } },
    });

    // 3. Customer Lifetime Value (CLV) - average total spent per customer
    // Use raw SQL to get avg order total per customer
    const clvResult = await this.prisma.$queryRaw`
      SELECT
        AVG(customer_total) as avg_clv,
        MAX(customer_total) as max_clv
      FROM (
        SELECT customer_id, SUM((pricing->>'total')::numeric) as customer_total
        FROM orders
        WHERE restaurant_id = ${businessId}
          AND customer_id IS NOT NULL
          AND status = 'completed'
          AND deleted_at IS NULL
        GROUP BY customer_id
      ) sub
    `;

    // 4. Retention rate — customers who ordered more than once in last 90 days
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const retentionResult = await this.prisma.$queryRaw`
      SELECT
        COUNT(DISTINCT customer_id) as total_with_orders,
        COUNT(DISTINCT CASE WHEN order_count > 1 THEN customer_id END) as repeat_customers
      FROM (
        SELECT customer_id, COUNT(*) as order_count
        FROM orders
        WHERE restaurant_id = ${businessId}
          AND customer_id IS NOT NULL
          AND status = 'completed'
          AND deleted_at IS NULL
          AND created_at >= ${ninetyDaysAgo}
        GROUP BY customer_id
      ) sub
    `;

    // 5. Top customers by spending
    const topCustomers = await this.prisma.$queryRaw`
      SELECT
        c.id, c.name, c.phone,
        COUNT(o.id) as order_count,
        SUM((o.pricing->>'total')::numeric) as total_spent,
        MAX(o.created_at) as last_order_date
      FROM customers c
      JOIN orders o ON o.customer_id = c.id
      WHERE c.restaurant_id = ${businessId}
        AND o.status = 'completed'
        AND o.deleted_at IS NULL
      GROUP BY c.id, c.name, c.phone
      ORDER BY total_spent DESC
      LIMIT 10
    `;

    return {
      totalCustomers,
      newThisMonth,
      avgClv: (clvResult as any[])[0]?.avg_clv || 0,
      maxClv: (clvResult as any[])[0]?.max_clv || 0,
      retentionRate:
        (retentionResult as any[])[0]?.total_with_orders > 0
          ? Math.round(
              ((retentionResult as any[])[0].repeat_customers /
                (retentionResult as any[])[0].total_with_orders) *
                100,
            )
          : 0,
      repeatCustomers: Number(
        (retentionResult as any[])[0]?.repeat_customers || 0,
      ),
      topCustomers: (topCustomers as any[]).map((c) => ({
        id: c.id,
        name: c.name,
        // Raw SQL returns the stored (encrypted) phone — decrypt for display.
        phone: c.phone ? decryptField(c.phone) : c.phone,
        orderCount: Number(c.order_count),
        totalSpent: Number(c.total_spent),
        lastOrderDate: c.last_order_date,
      })),
    };
  }

  async exportCsv(
    businessId: string,
    options?: { status?: string; search?: string },
  ) {
    const where: Record<string, unknown> = { restaurantId: businessId };

    if (options?.status) {
      where.status = options.status;
    }

    if (options?.search) {
      where.OR = this.buildSearchOr(options.search);
    }

    const customers = await this.prisma.customer.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 10000,
    });

    return customers.map((c) => this.decryptCustomer(c));
  }
}
