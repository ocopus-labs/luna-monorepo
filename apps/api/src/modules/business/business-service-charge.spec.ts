import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateBusinessSettingsDto } from './dto/business-settings.dto';
import {
  businessPricingSettings,
  priceOrder,
} from 'src/modules/tax/utils/order-pricing';

/**
 * BE-05: the service charge is a real, validated business setting. Before this
 * `settings.serviceCharge` was in no DTO, so the whitelist stripped it and no
 * business could set one, while pricing already read (and taxed) it.
 */

const errorsFor = async (body: Record<string, unknown>) => {
  const dto = plainToInstance(UpdateBusinessSettingsDto, body);
  const errors = await validate(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return errors.map((e) => e.property);
};

describe('UpdateBusinessSettingsDto.serviceCharge (BE-05)', () => {
  it.each([[0], [10], [12.5], [100], [null]])('accepts %p', async (value) => {
    expect(await errorsFor({ serviceCharge: value })).toEqual([]);
  });

  it.each([[-1], [100.01], [12.345], ['10'], [{ type: 'percentage' }]])(
    'rejects %p',
    async (value) => {
      expect(await errorsFor({ serviceCharge: value })).toEqual([
        'serviceCharge',
      ]);
    },
  );
});

describe('the saved setting drives pricing', () => {
  it('a stored percent is read by the POS pricing settings', () => {
    expect(
      businessPricingSettings({ taxRate: '5', serviceCharge: 10 }),
    ).toEqual({ taxRate: 5, serviceChargeRate: 10 });
    // 0 / null clear it
    expect(businessPricingSettings({ serviceCharge: 0 })).toEqual({
      taxRate: 0,
    });
    expect(businessPricingSettings({ serviceCharge: null })).toEqual({
      taxRate: 0,
    });
  });

  it('applies after the discount and before tax, and is taxed', () => {
    const priced = priceOrder({
      lines: [{ id: 'l1', name: 'Thali', amount: 200, taxRate: 5 }],
      discount: { type: 'percentage', value: 10 },
      serviceChargeRate: 10,
      tax: { mode: 'flat' },
    });
    // 200 − 20 = 180; service charge 18; tax 5% of 198 = 9.90.
    expect(priced).toMatchObject({
      subtotal: 200,
      discountAmount: 20,
      serviceCharge: 18,
      serviceChargeRate: 10,
      taxAmount: 9.9,
      total: 207.9,
    });
  });
});
