import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';

@Injectable()
export class DisplayService {
  constructor(private readonly prisma: PrismaService) {}

  async getDisplayQueue(slug: string) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: {
        id: true,
        name: true,
        logo: true,
      },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const orders = await this.prisma.order.findMany({
      where: {
        restaurantId: restaurant.id,
        status: { in: ['preparing', 'ready'] },
        deletedAt: null,
      },
      select: {
        id: true,
        orderNumber: true,
        status: true,
        orderType: true,
        updatedAt: true,
      },
      orderBy: { updatedAt: 'desc' },
    });

    return {
      businessName: restaurant.name,
      businessLogo: restaurant.logo,
      businessId: restaurant.id,
      orders: orders.map((order) => ({
        id: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        orderType: order.orderType,
        updatedAt: order.updatedAt.toISOString(),
      })),
    };
  }
}
