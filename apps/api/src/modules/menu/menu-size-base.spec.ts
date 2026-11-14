import { BadRequestException } from '@nestjs/common';
import { assertSizesHaveBase } from './menu-size-base';

describe('assertSizesHaveBase (CQ-1)', () => {
  it('accepts no sizes, and sizes with one or more at the base', () => {
    expect(() => assertSizesHaveBase(undefined)).not.toThrow();
    expect(() => assertSizesHaveBase([])).not.toThrow();
    expect(() =>
      assertSizesHaveBase([{ price: 0 }, { price: 150 }]),
    ).not.toThrow();
    expect(() =>
      assertSizesHaveBase([{ price: 0 }, { price: 0 }, { price: 50 }]),
    ).not.toThrow();
  });

  it('refuses sizes that all cost more than the item, saying how to fix it', () => {
    let error: unknown;
    try {
      assertSizesHaveBase([{ price: 150 }, { price: 0.01 }]);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(BadRequestException);
    const body = (error as BadRequestException).getResponse() as {
      code: string;
      message: string;
    };
    expect(body.code).toBe('MENU_SIZE_BASE_MISSING');
    expect(body.message).toMatch(/extra price to 0/);
    expect(body.message).toMatch(/full price for each size/);
  });
});
