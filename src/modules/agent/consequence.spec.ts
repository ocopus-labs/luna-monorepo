import { describeConsequence } from './consequence';
import { DESTRUCTIVE_TOOL_CASES } from 'src/modules/mcp/destructive-tools';

describe('describeConsequence', () => {
  describe('the money path', () => {
    it('names the amount, the method and the order', () => {
      expect(
        describeConsequence(
          'create-payment',
          {
            orderId: '3f2a1b8c-0000-4000-8000-000000000000',
            amount: 450,
            method: 'cash',
          },
          { currency: 'INR' },
        ).text,
      ).toBe('Record a cash payment of ₹450.00 against order 3f2a1b8c');
    });

    it('formats in the business currency, not a hardcoded one', () => {
      const { text } = describeConsequence(
        'create-payment',
        { orderId: 'x', amount: 20, method: 'card' },
        { currency: 'GBP' },
      );
      expect(text).toContain('£20.00');
    });

    it('degrades to the currency code when the amount is unusable', () => {
      // Better a clumsy sentence than "NaN" on the one line whose job is
      // telling someone how much money is about to move.
      expect(
        describeConsequence('create-payment', { amount: 'not a number' }).text,
      ).toContain('an amount');
    });

    it('states the direction of a loyalty adjustment', () => {
      expect(
        describeConsequence('adjust-loyalty-points', {
          customerId: 'abcdefgh-0000',
          points: -100,
        }).text,
      ).toBe('Deduct 100 loyalty points from customer abcdefgh');
      expect(
        describeConsequence('adjust-loyalty-points', { points: 50 }).text,
      ).toBe('Add 50 loyalty points to customer');
    });

    it('describes a stock adjustment by what it does, not by its enum', () => {
      expect(
        describeConsequence('adjust-stock', {
          itemId: 'i',
          type: 'waste',
          quantity: 3,
        }).text,
      ).toBe('Write off 3 of inventory item i');
    });

    it('counts the items on an order rather than dumping them', () => {
      expect(
        describeConsequence('create-order', {
          orderType: 'dine_in',
          items: [{}, {}],
        }).text,
      ).toBe('Create a dine in order with 2 items');
      expect(
        describeConsequence('create-order', {
          orderType: 'takeaway',
          items: [{}],
        }).text,
      ).toBe('Create a takeaway order with 1 item');
    });
  });

  describe('references', () => {
    it('prefers a number a person would recognise over a UUID', () => {
      expect(
        describeConsequence('update-order-status', {
          orderId: '3f2a1b8c-0000-4000-8000-000000000000',
          orderNumber: 'ORD-1043',
          status: 'cancelled',
        }).text,
      ).toBe('Mark order ORD-1043 as cancelled');
    });

    it('truncates a UUID but leaves a short id alone', () => {
      expect(
        describeConsequence('cancel-reservation', {
          reservationId: '3f2a1b8c-0000-4000-8000-000000000000',
        }).text,
      ).toBe('Cancel reservation 3f2a1b8c');
      expect(
        describeConsequence('cancel-reservation', { reservationId: 'R-7' })
          .text,
      ).toBe('Cancel reservation R-7');
    });

    it('still reads as a sentence when the input names nothing', () => {
      expect(describeConsequence('cancel-reservation', {}).text).toBe(
        'Cancel reservation',
      );
    });
  });

  describe('PII', () => {
    it('does not quote a phone number back into the consequence', () => {
      // The consequence is persisted with the message. A number in a
      // transcript is plaintext PII somewhere the encrypted customer path
      // never put it.
      const { text } = describeConsequence('send-sms', {
        to: '+919876543210',
        message: 'hi',
      });
      expect(text).not.toContain('9876543210');
      expect(text).toBe('Send an SMS to the customer — it cannot be recalled');
    });
  });

  describe('the generic fallback', () => {
    it('builds a sentence from the verb and the noun phrase', () => {
      expect(describeConsequence('update-tax-settings', {}).text).toBe(
        'Update tax settings',
      );
    });

    it('appends an amount and a status when the input carries them', () => {
      expect(
        describeConsequence(
          'process-refund',
          { refundId: 'abcdefghijklmnop', amount: 200, status: 'approved' },
          { currency: 'INR' },
        ).text,
      ).toBe('Process refund abcdefgh — ₹200.00, to approved');
    });

    it('does not leave a dangling reference when the input names nothing', () => {
      expect(describeConsequence('set-something', { status: 'on' }).text).toBe(
        'Set something — to on',
      );
    });

    it('names the tool honestly when the verb is unrecognised', () => {
      expect(describeConsequence('frobnicate-widget', {}).text).toBe(
        'Run frobnicate widget',
      );
    });

    it('accepts underscore-style tool names', () => {
      expect(describeConsequence('delete_customer', {}).text).toBe(
        'Permanently delete customer and their contact details',
      );
    });
  });

  describe('severity', () => {
    it('marks every canonical destructive tool high', () => {
      for (const { tool } of DESTRUCTIVE_TOOL_CASES) {
        expect(describeConsequence(tool, {}).severity).toBe('high');
      }
    });

    it('marks anything carrying money high', () => {
      expect(
        describeConsequence('create-payment', { amount: 1 }).severity,
      ).toBe('high');
      expect(
        describeConsequence('update-item-price', { price: 1 }).severity,
      ).toBe('high');
    });

    it('leaves ordinary mutations at medium', () => {
      expect(describeConsequence('update-menu-item', {}).severity).toBe(
        'medium',
      );
    });
  });

  describe('robustness', () => {
    it('never throws and never returns an empty string', () => {
      const inputs: unknown[] = [
        undefined,
        null,
        'a string',
        42,
        [],
        { items: 'not an array' },
      ];
      for (const input of inputs) {
        const result = describeConsequence('delete-customer', input);
        expect(result.text.length).toBeGreaterThan(0);
      }
      expect(describeConsequence('', {}).text.length).toBeGreaterThan(0);
    });
  });
});
