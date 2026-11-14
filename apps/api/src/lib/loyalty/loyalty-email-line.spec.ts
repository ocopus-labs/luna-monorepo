import { loyaltyEmailLine } from './order-loyalty';

/** CQ-26 (CE-6): the email receipt says what the bill earned. */
describe('loyaltyEmailLine', () => {
  it('shows points earned and the balance', () => {
    const html = loyaltyEmailLine({ pointsEarned: 24, pointsBalance: 1037 });
    expect(html).toContain('Points earned: <strong>24</strong>');
    expect(html).toContain('Balance: <strong>1,037</strong>');
  });

  it('is empty without points', () => {
    expect(loyaltyEmailLine(null)).toBe('');
    expect(loyaltyEmailLine(undefined)).toBe('');
    expect(loyaltyEmailLine({ pointsEarned: 0, pointsBalance: 9 })).toBe('');
  });
});
