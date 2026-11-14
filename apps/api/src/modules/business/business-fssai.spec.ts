import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateBusinessDto } from './dto';
import {
  fssaiUpdateOf,
  isIdentityChange,
  withFssaiNumber,
} from './business-update-steps';

// CQ-16: the FSSAI number (businessInfo.fssaiNumber), validated on the
// server: 14 digits, spaces and dashes removed, null or '' clears it.

async function errorsFor(fssaiNumber: unknown) {
  const dto = plainToInstance(UpdateBusinessDto, { fssaiNumber });
  const errors = await validate(dto, { whitelist: true });
  return { dto, errors: errors.filter((e) => e.property === 'fssaiNumber') };
}

describe('UpdateBusinessDto.fssaiNumber (CQ-16)', () => {
  it('accepts 14 digits, with spaces or dashes removed', async () => {
    const plain = await errorsFor('11521998000123');
    expect(plain.errors).toEqual([]);
    const spaced = await errorsFor('1152 1998-000 123');
    expect(spaced.errors).toEqual([]);
    expect(spaced.dto.fssaiNumber).toBe('11521998000123');
  });

  it('refuses anything that is not 14 digits', async () => {
    for (const bad of [
      '1152199800012',
      '115219980001234',
      '1152199800012A',
      1152199800012,
    ]) {
      const { errors } = await errorsFor(bad);
      expect(errors).toHaveLength(1);
    }
  });

  it('lets null and an empty string through (they clear it)', async () => {
    expect((await errorsFor(null)).errors).toEqual([]);
    expect((await errorsFor('')).errors).toEqual([]);
  });
});

describe('the FSSAI write (CQ-16)', () => {
  it('normalises, clears, and refuses non-HTTP callers sending a bad number', () => {
    expect(fssaiUpdateOf(undefined)).toBeUndefined();
    expect(fssaiUpdateOf(null)).toBeNull();
    expect(fssaiUpdateOf('  ')).toBeNull();
    expect(fssaiUpdateOf('1152-1998-000123')).toBe('11521998000123');
    expect(() => fssaiUpdateOf('12345')).toThrow(BadRequestException);
  });

  it('merges into businessInfo, keeping its other keys', () => {
    const info = { type: 'restaurant', subType: 'cafe' };
    expect(withFssaiNumber(info, '11521998000123')).toEqual({
      type: 'restaurant',
      subType: 'cafe',
      fssaiNumber: '11521998000123',
    });
    expect(
      withFssaiNumber({ ...info, fssaiNumber: '11521998000123' }, null),
    ).toEqual(info);
    expect(withFssaiNumber(null, '11521998000123')).toEqual({
      fssaiNumber: '11521998000123',
    });
  });

  it('is an identity change (versioned with the identity section)', () => {
    expect(isIdentityChange({ fssaiNumber: '11521998000123' })).toBe(true);
    expect(isIdentityChange({ fssaiNumber: null })).toBe(true);
    expect(isIdentityChange({})).toBe(false);
  });
});
