import {
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CreateSegmentDto } from './dto';

@Injectable()
export class SegmentService {
  private readonly logger = new Logger(SegmentService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Builds a Prisma where clause from segment rule JSON.
   * Supports: minOrders, minSpend, lastVisitDays, tags, status.
   */
  buildSegmentFilter(rules: Record<string, any>, businessId: string) {
    const where: Record<string, any> = { restaurantId: businessId };

    if (rules.status) {
      where.status = rules.status;
    }

    if (rules.tags?.length) {
      where.tags = { hasSome: rules.tags };
    }

    if (rules.lastVisitDays) {
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - rules.lastVisitDays);
      // Customers whose last order was within the window
      where.orders = {
        some: {
          createdAt: { gte: cutoffDate },
          deletedAt: null,
          status: 'completed',
        },
      };
    }

    return where;
  }

  /**
   * Evaluates segment rules and returns matching customer IDs + count.
   * For minOrders/minSpend we use raw SQL aggregation to filter properly.
   */
  async evaluateRules(
    businessId: string,
    rules: Record<string, any>,
  ): Promise<{ customerIds: string[]; count: number }> {
    const hasAggregateFilters = rules.minOrders || rules.minSpend;

    if (hasAggregateFilters) {
      return this.evaluateWithAggregates(businessId, rules);
    }

    // Simple Prisma-based filtering for non-aggregate rules
    const where = this.buildSegmentFilter(rules, businessId);
    const customers = await this.prisma.customer.findMany({
      where,
      select: { id: true },
    });

    return {
      customerIds: customers.map((c) => c.id),
      count: customers.length,
    };
  }

  /**
   * Uses raw SQL to handle aggregate filters (minOrders, minSpend)
   * combined with simple filters (tags, status, lastVisitDays).
   */
  private async evaluateWithAggregates(
    businessId: string,
    rules: Record<string, any>,
  ): Promise<{ customerIds: string[]; count: number }> {
    const conditions: string[] = ['c.restaurant_id = $1'];
    const params: any[] = [businessId];
    let paramIndex = 2;

    if (rules.status) {
      conditions.push(`c.status = $${paramIndex}`);
      params.push(rules.status);
      paramIndex++;
    }

    if (rules.tags?.length) {
      conditions.push(`c.tags && $${paramIndex}::text[]`);
      params.push(rules.tags);
      paramIndex++;
    }

    // Build HAVING clauses for aggregate filters
    const havingClauses: string[] = [];

    if (rules.minOrders) {
      havingClauses.push(`COUNT(o.id) >= $${paramIndex}`);
      params.push(rules.minOrders);
      paramIndex++;
    }

    if (rules.minSpend) {
      havingClauses.push(
        `COALESCE(SUM((o.pricing->>'total')::numeric), 0) >= $${paramIndex}`,
      );
      params.push(rules.minSpend);
      paramIndex++;
    }

    // lastVisitDays filter on most recent order date
    if (rules.lastVisitDays) {
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - rules.lastVisitDays);
      havingClauses.push(`MAX(o.created_at) >= $${paramIndex}`);
      params.push(cutoffDate);
      paramIndex++;
    }

    const havingSql =
      havingClauses.length > 0
        ? `HAVING ${havingClauses.join(' AND ')}`
        : '';

    const query = `
      SELECT c.id
      FROM customers c
      LEFT JOIN orders o ON o.customer_id = c.id
        AND o.deleted_at IS NULL
        AND o.status = 'completed'
      WHERE ${conditions.join(' AND ')}
      GROUP BY c.id
      ${havingSql}
    `;

    const results: Array<{ id: string }> =
      await this.prisma.$queryRawUnsafe(query, ...params);

    return {
      customerIds: results.map((r) => r.id),
      count: results.length,
    };
  }

  async createSegment(businessId: string, dto: CreateSegmentDto) {
    const { count } = await this.evaluateRules(
      businessId,
      dto.rules as Record<string, any>,
    );

    const segment = await this.prisma.customerSegment.create({
      data: {
        restaurantId: businessId,
        name: dto.name,
        rules: dto.rules as object,
        autoRefresh: dto.autoRefresh ?? false,
        customerCount: count,
      },
    });

    this.logger.log(
      `Segment created: ${segment.id} (${segment.name}) with ${count} customers`,
    );

    return { message: 'Segment created successfully', segment };
  }

  async getSegments(businessId: string) {
    const segments = await this.prisma.customerSegment.findMany({
      where: { restaurantId: businessId },
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { campaigns: true } },
      },
    });

    return { segments };
  }

  async getSegment(businessId: string, segmentId: string) {
    const segment = await this.prisma.customerSegment.findFirst({
      where: { id: segmentId, restaurantId: businessId },
      include: {
        campaigns: {
          orderBy: { createdAt: 'desc' },
          take: 10,
        },
      },
    });

    if (!segment) {
      throw new NotFoundException('Segment not found');
    }

    return { segment };
  }

  async previewSegment(
    businessId: string,
    rules: Record<string, any>,
  ) {
    const { customerIds, count } = await this.evaluateRules(
      businessId,
      rules,
    );

    // Fetch a preview sample of matching customers (max 50)
    const customers = await this.prisma.customer.findMany({
      where: { id: { in: customerIds.slice(0, 50) } },
      select: {
        id: true,
        name: true,
        phone: true,
        email: true,
        tags: true,
        status: true,
      },
    });

    return { count, customers };
  }

  async refreshSegment(businessId: string, segmentId: string) {
    const segment = await this.prisma.customerSegment.findFirst({
      where: { id: segmentId, restaurantId: businessId },
    });

    if (!segment) {
      throw new NotFoundException('Segment not found');
    }

    const { count } = await this.evaluateRules(
      businessId,
      segment.rules as Record<string, any>,
    );

    const updated = await this.prisma.customerSegment.update({
      where: { id: segmentId },
      data: { customerCount: count },
    });

    return { message: 'Segment refreshed', segment: updated };
  }

  async deleteSegment(businessId: string, segmentId: string) {
    const segment = await this.prisma.customerSegment.findFirst({
      where: { id: segmentId, restaurantId: businessId },
    });

    if (!segment) {
      throw new NotFoundException('Segment not found');
    }

    await this.prisma.customerSegment.delete({
      where: { id: segmentId },
    });

    return { message: 'Segment deleted successfully' };
  }
}
