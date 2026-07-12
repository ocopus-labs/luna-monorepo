import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  buildEncryptedCustomerPii,
  decryptCustomerPii,
  customerPhoneIndex,
} from '../../lib/crypto';

export interface EndCustomerSummary {
  id: string;
  phoneNumber: string | null;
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
    if (!endCustomer.phoneNumber) {
      throw new ConflictException('End-customer has no verified phone number');
    }

    const existing = await this.findExistingByPhone(
      restaurantId,
      endCustomer.phoneNumber,
    );

    if (!existing) {
      this.logger.log(
        {
          event: 'customer.create',
          restaurantId,
          endCustomerId: endCustomer.id,
          phoneSuffix: endCustomer.phoneNumber?.slice(-4),
        },
        'Customer created',
      );
      // Encrypt + index PII exactly like CustomerService so this self-signup
      // row is findable by (and dedups against) the POS-created customers.
      const created = await this.prisma.customer.create({
        data: {
          restaurantId,
          name: endCustomer.name ?? 'Customer',
          endCustomerId: endCustomer.id,
          createdBy: 'self-signup',
          ...buildEncryptedCustomerPii({
            phone: endCustomer.phoneNumber,
            email: endCustomer.email,
          }),
        } as Prisma.CustomerUncheckedCreateInput,
      });
      return decryptCustomerPii(created);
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
      return decryptCustomerPii(existing);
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
      const updated = await this.prisma.customer.update({
        where: { id: existing.id },
        data: { endCustomerId: endCustomer.id },
      });
      return decryptCustomerPii(updated);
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

  /**
   * Look up a business's customer by phone — via the blind index when encrypted
   * (the encrypted `phone` column can't be matched by equality), else the unique
   * plaintext constraint.
   */
  private async findExistingByPhone(restaurantId: string, phone: string) {
    const idx = customerPhoneIndex(phone);
    if (idx) {
      return this.prisma.customer.findFirst({
        where: { restaurantId, phoneIndex: idx },
      });
    }
    return this.prisma.customer.findUnique({
      where: { restaurantId_phone: { restaurantId, phone } },
    });
  }

  async assertPhoneAvailable(
    endCustomerId: string,
    phoneNumber: string,
  ): Promise<void> {
    const holder = await this.prisma.endCustomer.findUnique({
      where: { phoneNumber },
    });
    if (!holder || holder.id === endCustomerId) return;
    throw new ConflictException(
      'This phone is already linked to another account. Please sign in with it instead.',
    );
  }
}
