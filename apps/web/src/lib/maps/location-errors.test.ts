import { describe, expect, it } from 'vitest';
import { indianLocationErrors } from './location-errors';

const blank = { line1: '', landmark: '', area: '', city: '', state: '', pincode: '' };

describe('indianLocationErrors (MAP-2, indianAddressSchema)', () => {
  it('lets the business address stay empty, but checks what was entered', () => {
    expect(indianLocationErrors(blank, { required: false })).toEqual({});
    expect(indianLocationErrors({ ...blank, pincode: '011045' }, { required: false })).toEqual({
      pincode: 'Enter the 6-digit pincode, for example 400001.',
    });
    expect(indianLocationErrors({ ...blank, state: 'Dubai' }, { required: false })).toEqual({
      state: 'Choose a state from the list',
    });
    expect(
      indianLocationErrors(
        { ...blank, state: 'Maharashtra', pincode: '411045' },
        { required: false },
      ),
    ).toEqual({});
  });

  it('asks for every part of a delivery address', () => {
    expect(Object.keys(indianLocationErrors(blank, { required: true })).sort()).toEqual([
      'city',
      'line1',
      'pincode',
      'state',
    ]);
    expect(
      indianLocationErrors(
        { ...blank, line1: 'GHD Marg 45', city: 'Pune', state: 'Maharashtra', pincode: '411045' },
        { required: true },
      ),
    ).toEqual({});
  });
});
