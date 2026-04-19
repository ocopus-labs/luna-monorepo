import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CreateCustomerDto, UpdateCustomerDto } from './dto';
import type { CustomerStats } from './interfaces';
import {
  encryptField,
  decryptField,
  encryptJsonField,
  decryptJsonField,
  blindIndex,
  isEncryptionEnabled,
} from 'src/lib/crypto';

@Injectable()
export class CustomerService {
  private readonly logger = new Logger(CustomerService.name);

  constructor(private readonly prisma: PrismaService) {}

  async create(
    businessId: string,
    dto: CreateCustomerDto,
    userId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    // Check phone uniqueness within this business
    const existing = await this.prisma.customer.findUnique({
      where: {
        restaurantId_phone: { restaurantId: businessId, phone: dto.phone },
      },
    });

    if (existing) {
      throw new ConflictException(
        'A customer with this phone number already exists',
      );
    }

    const customer = await this.prisma.$transaction(async (tx) => {
      const created = await tx.customer.create({
        data: {
          restaurantId: businessId,
          name: dto.name,
          phone: isEncryptionEnabled() ? encryptField(dto.phone) : dto.phone,
          email: dto.email
            ? isEncryptionEnabled()
              ? encryptField(dto.email)
              : dto.email
            : undefined,
          address: dto.address
            ? isEncryptionEnabled()
              ? encryptJsonField(dto.address)
              : (dto.address as object)
            : undefined,
          notes: dto.notes,
          tags: dto.tags || [],
          taxId: dto.taxId
            ? isEncryptionEnabled()
              ? encryptField(dto.taxId)
              : dto.taxId
            : undefined,
          phoneIndex: blindIndex(dto.phone) || undefined,
          createdBy: userId,
        },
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

    return { message: 'Customer created successfully', customer };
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
      const search = options.search;
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search } },
        { email: { contains: search, mode: 'insensitive' } },
      ];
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

    return { customers, total };
  }

  async findById(businessId: string, customerId: string) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, restaurantId: businessId },
    });

    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    return { customer };
  }

  async findByPhone(businessId: string, phone: string) {
    let customer;

    // Use blind index search when encryption is enabled
    const idx = blindIndex(phone);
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

    return { customer };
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

    // Calculate order stats
    const totalOrders = customer.orders.length;
    const totalSpent = customer.orders
      .filter((o) => o.status === 'completed' && o.paymentStatus === 'paid')
      .reduce((sum, o) => {
        const pricing = o.pricing as Record<string, number>;
        return sum + (pricing.total || 0);
      }, 0);
    const lastOrder = customer.orders[0] || null;

    return {
      customer,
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

    // Check phone uniqueness if phone is being changed
    if (dto.phone && dto.phone !== existing.phone) {
      const duplicate = await this.prisma.customer.findUnique({
        where: {
          restaurantId_phone: { restaurantId: businessId, phone: dto.phone },
        },
      });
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
          ...(dto.phone !== undefined && { phone: dto.phone }),
          ...(dto.email !== undefined && { email: dto.email }),
          ...(dto.address !== undefined && { address: dto.address as object }),
          ...(dto.notes !== undefined && { notes: dto.notes }),
          ...(dto.tags !== undefined && { tags: dto.tags }),
          ...(dto.taxId !== undefined && { taxId: dto.taxId }),
          ...(dto.status !== undefined && { status: dto.status }),
        },
      });

      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId,
          action: 'customer.update',
          resource: 'customer',
          resourceId: customerId,
          details: { changes: dto } as object,
          ipAddress: context?.ipAddress,
          userAgent: context?.userAgent,
        },
      });

      return updated;
    });

    return { message: 'Customer updated successfully', customer };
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
          details: { name: existing.name, phone: existing.phone } as object,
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
        phone: c.phone,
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
      const search = options.search;
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search } },
        { email: { contains: search, mode: 'insensitive' } },
      ];
    }

    const customers = await this.prisma.customer.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 10000,
    });

    return customers;
  }
}
