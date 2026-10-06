import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateBusinessSettingsDto } from 'src/modules/business/dto/business-settings.dto';
import { CreateBusinessSettingsDto } from 'src/modules/business/dto/create-business.dto';
import { CreatePlanDto } from 'src/modules/admin/dto/create-plan.dto';
import {
  UpdateTaxSettingsDto,
  ValidateRegistrationDto,
} from 'src/modules/tax/dto/update-tax-settings.dto';
import { IsCurrencyCode } from './is-currency-code.decorator';

/**
 * BE-40: currency and tax regime were accepted as any string, so `inr` or
 * `rupees` persisted and broke money formatting and payment providers, and an
 * unknown regime was silently computed as `vat_eu`. Both are known ids now.
 */
class Probe {
  @IsCurrencyCode()
  currency: unknown;
}

const errorsFor = async (cls: new () => object, body: object) =>
  validate(plainToInstance(cls, body) as object, { whitelist: true });

describe('IsCurrencyCode', () => {
  it.each(['INR', 'USD', 'EUR', 'AED'])('accepts %s', async (currency) => {
    await expect(errorsFor(Probe, { currency })).resolves.toEqual([]);
  });

  it.each(['inr', 'Inr', 'RS', 'rupees', 'XYZ', '', 42, null])(
    'rejects %p',
    async (currency) => {
      const errors = await errorsFor(Probe, { currency });
      expect(errors).toHaveLength(1);
      expect(errors[0].constraints).toHaveProperty('isCurrencyCode');
    },
  );
});

describe('currency on the write DTOs (BE-40)', () => {
  it('business settings update', async () => {
    await expect(
      errorsFor(UpdateBusinessSettingsDto, { currency: 'INR' }),
    ).resolves.toEqual([]);
    expect(
      await errorsFor(UpdateBusinessSettingsDto, { currency: 'inr' }),
    ).toHaveLength(1);
  });

  it('business create settings', async () => {
    const base = { timezone: 'Asia/Kolkata' };
    await expect(
      errorsFor(CreateBusinessSettingsDto, { ...base, currency: 'INR' }),
    ).resolves.toEqual([]);
    expect(
      await errorsFor(CreateBusinessSettingsDto, { ...base, currency: 'Rs' }),
    ).toHaveLength(1);
  });

  it('subscription plan (admin)', async () => {
    const base = {
      name: 'PRO',
      slug: 'pro',
      displayName: 'Pro',
      maxLocations: 1,
      maxTeamMembers: 1,
      maxOrdersPerMonth: 1,
      features: {},
    };
    const ok = await errorsFor(CreatePlanDto, { ...base, currency: 'INR' });
    expect(ok.filter((e) => e.property === 'currency')).toEqual([]);
    const bad = await errorsFor(CreatePlanDto, { ...base, currency: 'rupee' });
    expect(bad.map((e) => e.property)).toContain('currency');
  });
});

describe('tax regime (BE-40)', () => {
  it('accepts a known regime and rejects any other id', async () => {
    await expect(
      errorsFor(UpdateTaxSettingsDto, { regime: 'gst_india' }),
    ).resolves.toEqual([]);
    expect(
      await errorsFor(UpdateTaxSettingsDto, { regime: 'vat_gb' }),
    ).toHaveLength(1);
  });

  it('applies to registration-number validation too', async () => {
    expect(
      await errorsFor(ValidateRegistrationDto, {
        regime: 'foo',
        registrationNumber: '27AAPFU0939F1ZV',
      }),
    ).toHaveLength(1);
  });
});
