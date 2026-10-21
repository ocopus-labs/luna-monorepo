import { describe, expect, it } from 'vitest';
import { placeRouteFor } from './find-place';

describe('placeRouteFor (CX3 "Find a place")', () => {
  it.each([
    ['K7Q2M9XD', '/t/K7Q2M9XD'],
    ['k7q2-m9xd', '/t/K7Q2M9XD'],
    ['apla-adda', '/order-online/apla-adda'],
    ['https://luna.menu/apla-adda', '/order-online/apla-adda'],
    ['https://luna.menu/apla-adda/menu', '/order-online/apla-adda/menu'],
    ['luna.menu/apla-adda/i/item-1', null],
    ['https://luna.menu/apla-adda/T1?t=tok', '/order/apla-adda/T1?t=tok'],
    ['https://luna.menu/t/K7Q2M9XD', '/t/K7Q2M9XD'],
    ['https://luna.menu/track/abc123', '/order/track/abc123'],
    ['https://app.example.in/order-online/apla-adda', '/order-online/apla-adda'],
    ['/apla-adda/menu', '/order-online/apla-adda/menu'],
  ])('%s → %s', (input, route) => {
    expect(placeRouteFor(input)).toBe(route);
  });

  it.each([[''], ['   '], ['https://luna.menu/'], ['javascript:alert(1)'], ['https://luna.menu/login/x/y/z'], ['two words']])(
    '%s is not a place',
    (input) => {
      expect(placeRouteFor(input)).toBeNull();
    },
  );
});
