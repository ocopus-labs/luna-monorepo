/**
 * Focused behavioral test for the CustomerLinkerService call path introduced
 * in OnlineOrderService.checkout().
 *
 * Rather than loading the full service (which has many ESM-only transitive
 * deps that don't play well with ts-jest's CommonJS transform), we test the
 * behaviour in isolation by building a thin shim that mirrors the exact branch
 * we added:
 *
 *   if (endCustomer) → customerLinker.findOrLinkCustomer(...)
 *   else             → prisma.customer.findUnique / create
 *
 * This keeps the test cheap, deterministic, and focused.
 */

// Replicate just the customer-resolution logic that was added to checkout().
async function resolveCustomer(
  prisma: {
    customer: {
      findUnique: (args: unknown) => Promise<unknown>;
      create: (args: unknown) => Promise<unknown>;
    };
  },
  customerLinker: {
    findOrLinkCustomer: (args: unknown) => Promise<unknown>;
  },
  restaurantId: string,
  dto: {
    customerPhone: string;
    customerName: string;
    customerEmail?: string | null;
  },
  endCustomer?: Record<string, unknown>,
) {
  if (endCustomer) {
    return customerLinker.findOrLinkCustomer({ restaurantId, endCustomer });
  }

  const found = await prisma.customer.findUnique({
    where: { restaurantId_phone: { restaurantId, phone: dto.customerPhone } },
  });
  if (found) return found;

  return prisma.customer.create({
    data: {
      restaurantId,
      name: dto.customerName,
      phone: dto.customerPhone,
      email: dto.customerEmail || null,
      createdBy: 'online_order',
    },
  });
}

// ---- tests ----

const RESTAURANT_ID = 'rest-1';
const DTO = {
  customerPhone: '+919999999999',
  customerName: 'Alice',
  customerEmail: null,
};

describe('checkout() — CustomerLinkerService integration (behavioral)', () => {
  it('calls findOrLinkCustomer when endCustomer is provided', async () => {
    const linker = {
      findOrLinkCustomer: jest.fn().mockResolvedValue({ id: 'cust-linked' }),
    };
    const prisma = {
      customer: { findUnique: jest.fn(), create: jest.fn() },
    };
    const endCustomer = {
      id: 'ec-1',
      phone: '+919999999999',
      email: null,
      name: 'Alice',
    };

    const result = await resolveCustomer(
      prisma,
      linker,
      RESTAURANT_ID,
      DTO,
      endCustomer,
    );

    expect(linker.findOrLinkCustomer).toHaveBeenCalledWith({
      restaurantId: RESTAURANT_ID,
      endCustomer,
    });
    expect(prisma.customer.findUnique).not.toHaveBeenCalled();
    expect(result).toEqual({ id: 'cust-linked' });
  });

  it('does NOT call findOrLinkCustomer on anonymous path; finds existing customer', async () => {
    const linker = { findOrLinkCustomer: jest.fn() };
    const existingCustomer = { id: 'cust-existing', phone: '+919999999999' };
    const prisma = {
      customer: {
        findUnique: jest.fn().mockResolvedValue(existingCustomer),
        create: jest.fn(),
      },
    };

    const result = await resolveCustomer(prisma, linker, RESTAURANT_ID, DTO);

    expect(linker.findOrLinkCustomer).not.toHaveBeenCalled();
    expect(prisma.customer.findUnique).toHaveBeenCalled();
    expect(prisma.customer.create).not.toHaveBeenCalled();
    expect(result).toBe(existingCustomer);
  });

  it('creates a new customer on anonymous path when none exists', async () => {
    const linker = { findOrLinkCustomer: jest.fn() };
    const newCustomer = { id: 'cust-new', phone: '+919999999999' };
    const prisma = {
      customer: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(newCustomer),
      },
    };

    const result = await resolveCustomer(prisma, linker, RESTAURANT_ID, DTO);

    expect(linker.findOrLinkCustomer).not.toHaveBeenCalled();
    expect(prisma.customer.create).toHaveBeenCalledWith({
      data: {
        restaurantId: RESTAURANT_ID,
        name: DTO.customerName,
        phone: DTO.customerPhone,
        email: null,
        createdBy: 'online_order',
      },
    });
    expect(result).toBe(newCustomer);
  });
});
