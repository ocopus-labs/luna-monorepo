import { USER_ROLES } from '@ocopus/domain';
import {
  presentReservationContact,
  presentReservationsContact,
  seesFullGuestContact,
} from './reservation-contact';

/**
 * CX13 follow-up: STAFF see a booking guest's phone as its last four digits
 * only; MANAGER+ keep it (the customer-list rule, D8).
 */
const booking = {
  id: 'res-1',
  customerName: 'Priya',
  customerPhone: '+919876543210',
  customerEmail: 'priya@example.test',
  partySize: 2,
};

describe('presentReservationContact', () => {
  it.each([
    USER_ROLES.SUPER_ADMIN,
    USER_ROLES.FRANCHISE_OWNER,
    USER_ROLES.RESTAURANT_OWNER,
    USER_ROLES.MANAGER,
  ])('%s keeps the full phone and email', (role) => {
    expect(seesFullGuestContact(role)).toBe(true);
    expect(presentReservationContact(booking, role)).toEqual({
      ...booking,
      customerPhoneMasked: '•••• 3210',
      customerEmailMasked: 'p•••@example.test',
    });
  });

  it.each([USER_ROLES.STAFF, USER_ROLES.ACCOUNTANT, 'unknown', null, undefined])(
    '%s gets the last four digits only, no email',
    (role) => {
      expect(seesFullGuestContact(role)).toBe(false);
      const out = presentReservationContact(booking, role) as Record<
        string,
        unknown
      >;
      expect(out.customerPhone).toBeNull();
      expect(out.customerEmail).toBeNull();
      expect(out.customerPhoneMasked).toBe('•••• 3210');
      expect(out.customerEmailMasked).toBe('p•••@example.test');
      expect(JSON.stringify(out)).not.toContain('98765');
      expect(JSON.stringify(out)).not.toContain('priya@');
      // Everything else is untouched.
      expect(out).toMatchObject({ id: 'res-1', customerName: 'Priya' });
    },
  );

  it('a booking without contact gets empty masks', () => {
    const out = presentReservationContact(
      { id: 'r', customerPhone: null, customerEmail: null },
      USER_ROLES.STAFF,
    ) as Record<string, unknown>;
    expect(out).toMatchObject({
      customerPhone: null,
      customerEmail: null,
      customerPhoneMasked: '',
      customerEmailMasked: '',
    });
  });

  it('maps a list', () => {
    const out = presentReservationsContact(
      [booking, { ...booking, id: 'res-2', customerPhone: '+918888800001' }],
      USER_ROLES.STAFF,
    ) as Array<Record<string, unknown>>;
    expect(out.map((r) => r.customerPhoneMasked)).toEqual([
      '•••• 3210',
      '•••• 0001',
    ]);
    expect(out.every((r) => r.customerPhone === null)).toBe(true);
  });
});
