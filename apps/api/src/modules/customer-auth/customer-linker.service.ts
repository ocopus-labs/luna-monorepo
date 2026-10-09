import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  buildEncryptedCustomerPii,
  decryptCustomerPii,
  customerPhoneWhere,
  resolveCustomerPhone,
} from '../../lib/crypto';
import { normalizePhone } from '../../lib/common/utils';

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

  /**
   * Resolve the per-restaurant `Customer` for a signed-in end-customer.
   *
   * The phone comes from the account when it has been OTP-verified, and
   * otherwise from `contactPhone` — what the customer typed at checkout. Google
   * sign-in never yields a phone number, so without that fallback every
   * Google-only customer is unable to place an order.
   *
   * A typed phone is an unverified *claim* to an identity, so it is trusted to
   * create and reuse this account's own records but never to take over one that
   * already exists — see the walk-in branch below.
   */
  async findOrLinkCustomer(args: {
    restaurantId: string;
    endCustomer: EndCustomerSummary;
    /** Phone entered at checkout; used only when the account has no verified one. */
    contactPhone?: string | null;
  }) {
    const { restaurantId, endCustomer } = args;

    const verifiedPhone = endCustomer.phoneNumber;
    const rawPhone = verifiedPhone ?? args.contactPhone;
    // Canonicalize before any lookup or write: the blind index is computed from
    // the E.164 form, so searching with a raw string would miss its own row.
    const phone = normalizePhone(rawPhone);
    if (!phone) {
      throw new ConflictException(
        rawPhone
          ? 'That phone number is not valid. Please check and try again.'
          : 'No phone number available to identify this customer',
      );
    }
    const phoneVerified = verifiedPhone !== null && verifiedPhone !== undefined;

    const existing = await this.findExistingByPhone(restaurantId, phone);

    if (!existing) {
      this.logger.log(
        {
          event: 'customer.create',
          restaurantId,
          endCustomerId: endCustomer.id,
          phoneSuffix: phone.slice(-4),
          phoneVerified,
        },
        'Customer created',
      );
      // Encrypt + index PII exactly like CustomerService so this self-signup
      // row is findable by (and dedups against) the POS-created customers.
      try {
        const created = await this.prisma.customer.create({
          data: {
            restaurantId,
            name: endCustomer.name ?? 'Customer',
            endCustomerId: endCustomer.id,
            createdBy: 'self-signup',
            ...buildEncryptedCustomerPii({
              phone,
              email: endCustomer.email,
            }),
          } as Prisma.CustomerUncheckedCreateInput,
        });
        return decryptCustomerPii(created);
      } catch (err) {
        // A concurrent checkout created the same phone first (BE-CUS-17):
        // use that row instead of a 500.
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        ) {
          const winner = await this.findExistingByPhone(restaurantId, phone);
          if (winner) return decryptCustomerPii(winner);
        }
        throw err;
      }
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
      // An unverified phone must not claim a record it didn't create: the
      // walk-in row carries the in-store order history and loyalty balance, so
      // auto-linking on a typed number would hand a stranger's points to
      // whoever guessed it. The order still attaches to this customer (the
      // phone is theirs as far as the restaurant is concerned) — only the
      // identity merge waits for a verified number.
      if (!phoneVerified) {
        this.logger.log(
          {
            event: 'customer.walkin_autolink_skipped',
            customerId: existing.id,
            endCustomerId: endCustomer.id,
            restaurantId,
          },
          'Walk-in auto-link skipped: phone not verified',
        );
        return decryptCustomerPii(existing);
      }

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
   * Look up a business's live customer by phone, normalised to E.164 and
   * matched on the blind index (BE-CUS-12). Erased and merged rows have no
   * index and are never returned.
   */
  private async findExistingByPhone(restaurantId: string, phone: string) {
    const resolved = resolveCustomerPhone(phone);
    if (!resolved) return null;
    return this.prisma.customer.findFirst({
      where: {
        restaurantId,
        ...customerPhoneWhere(resolved),
        status: { in: ['active', 'inactive'] },
      },
    });
  }

  async assertPhoneAvailable(
    endCustomerId: string,
    phoneNumber: string,
  ): Promise<void> {
    // Canonicalize, or the guard is trivially sidestepped: a number already
    // held by another account matches only if both were stored identically.
    const holder = await this.prisma.endCustomer.findUnique({
      where: { phoneNumber: normalizePhone(phoneNumber) ?? phoneNumber },
    });
    if (!holder || holder.id === endCustomerId) return;
    throw new ConflictException(
      'This phone is already linked to another account. Please sign in with it instead.',
    );
  }
}
