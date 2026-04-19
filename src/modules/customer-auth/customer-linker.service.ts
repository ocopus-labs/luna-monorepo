import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface EndCustomerSummary {
  id: string;
  phone: string | null;
  email: string | null;
  name: string | null;
}

@Injectable()
export class CustomerLinkerService {
  private readonly logger = new Logger(CustomerLinkerService.name);

  constructor(private readonly prisma: PrismaService) {}

  async findOrLinkCustomer(args: {
    restaurantId: string;
    endCustomer: EndCustomerSummary;
  }) {
    const { restaurantId, endCustomer } = args;
    if (!endCustomer.phone) {
      throw new ConflictException('End-customer has no verified phone number');
    }

    const existing = await this.prisma.customer.findUnique({
      where: { restaurantId_phone: { restaurantId, phone: endCustomer.phone } },
    });

    if (!existing) {
      this.logger.log(
        {
          event: 'customer.create',
          restaurantId,
          endCustomerId: endCustomer.id,
          phoneSuffix: endCustomer.phone?.slice(-4),
        },
        'Customer created',
      );
      return this.prisma.customer.create({
        data: {
          restaurantId,
          phone: endCustomer.phone,
          email: endCustomer.email,
          name: endCustomer.name ?? 'Customer',
          endCustomerId: endCustomer.id,
          createdBy: 'self-signup',
        },
      });
    }

    if (existing.endCustomerId === endCustomer.id) {
      this.logger.debug(
        {
          event: 'customer.noop',
          customerId: existing.id,
          endCustomerId: endCustomer.id,
        },
        'Customer already linked (noop)',
      );
      return existing;
    }

    if (existing.endCustomerId === null) {
      this.logger.log(
        {
          event: 'customer.walkin_autolink',
          customerId: existing.id,
          endCustomerId: endCustomer.id,
          restaurantId,
        },
        'Walk-in customer auto-linked to end-customer',
      );
      return this.prisma.customer.update({
        where: { id: existing.id },
        data: { endCustomerId: endCustomer.id },
      });
    }

    this.logger.warn(
      {
        event: 'customer.conflict',
        customerId: existing.id,
        existingEndCustomerId: existing.endCustomerId,
        incomingEndCustomerId: endCustomer.id,
        restaurantId,
      },
      'Customer already linked to different end-customer',
    );
    throw new ConflictException(
      'Customer record already linked to another end-customer',
    );
  }

  async assertPhoneAvailable(
    endCustomerId: string,
    phone: string,
  ): Promise<void> {
    const holder = await this.prisma.endCustomer.findUnique({
      where: { phone },
    });
    if (!holder || holder.id === endCustomerId) return;
    throw new ConflictException(
      'This phone is already linked to another account. Please sign in with it instead.',
    );
  }
}
