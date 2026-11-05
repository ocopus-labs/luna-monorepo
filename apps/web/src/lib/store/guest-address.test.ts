import { describe, expect, it } from 'vitest';
import type { GeocodedAddress } from '@ocopus/ui/maps';
import { guestFields, prefillGuestAddress } from './guest-address';
import type { AddressDraft } from './AddressFields.svelte';

const EMPTY: AddressDraft = { line1: '', line2: '', landmark: '', city: '', state: '', pincode: '', pin: null };

const BANER: GeocodedAddress = {
  line1: 'Baner Rd',
  landmark: 'Hotel Sai',
  area: 'Baner',
  city: 'Pune',
  state: 'Maharashtra',
  pincode: '411045',
  country: 'IN',
};

const AUNDH: GeocodedAddress = { ...BANER, line1: 'ITI Rd', landmark: '', area: 'Aundh', pincode: '411007' };

describe('guestFields', () => {
  it('never a house line or landmark; street and area together', () => {
    expect(guestFields(BANER)).toEqual({
      line1: '',
      landmark: '',
      area: 'Baner Rd, Baner',
      city: 'Pune',
      state: 'Maharashtra',
      pincode: '411045',
    });
    expect(guestFields({ ...BANER, line1: 'Sai Empire, Baner' }).area).toBe('Sai Empire, Baner');
    expect(guestFields({ ...BANER, line1: '' }).area).toBe('Baner');
  });
});

describe('prefillGuestAddress', () => {
  it('a search pick fills an empty form, line 1 stays the guest’s', () => {
    const r = prefillGuestAddress({ ...EMPTY, line1: 'Flat 4B' }, BANER, {}, 'replace');
    expect(r.draft).toMatchObject({
      line1: 'Flat 4B',
      line2: 'Baner Rd, Baner',
      landmark: '',
      city: 'Pune',
      state: 'Maharashtra',
      pincode: '411045',
    });
    expect(r.changed).toBe(true);
  });

  it('moving the pin refreshes untouched parts, never typed ones', () => {
    const first = prefillGuestAddress(EMPTY, BANER, {}, 'replace');
    const typed = { ...first.draft, pincode: '411046' };
    const moved = prefillGuestAddress(typed, AUNDH, first.auto, 'refresh');
    expect(moved.draft.line2).toBe('ITI Rd, Aundh');
    expect(moved.draft.pincode).toBe('411046');
    expect(moved.draft.landmark).toBe('');
  });

  it('a saved address keeps its lines when the pin is nudged', () => {
    const saved: AddressDraft = {
      ...EMPTY,
      line1: '12, Sai Empire',
      line2: 'Baner',
      city: 'Pune',
      state: 'Maharashtra',
      pincode: '411045',
    };
    const r = prefillGuestAddress(saved, AUNDH, {}, 'refresh');
    expect(r.draft).toEqual(saved);
    expect(r.changed).toBe(false);
  });

  it('a typed landmark is kept', () => {
    const r = prefillGuestAddress({ ...EMPTY, landmark: 'Opp. the park gate' }, BANER, {}, 'replace');
    expect(r.draft.landmark).toBe('Opp. the park gate');
  });

  it('fill-empty only fills the gaps', () => {
    const r = prefillGuestAddress({ ...EMPTY, city: 'Pimpri' }, BANER, {}, 'fill-empty');
    expect(r.draft.city).toBe('Pimpri');
    expect(r.draft.pincode).toBe('411045');
  });
});
