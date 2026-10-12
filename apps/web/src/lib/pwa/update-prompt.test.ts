import { describe, expect, it } from 'vitest';
import {
  SNOOZE_MS,
  isKioskPath,
  shouldAutoApply,
  snoozeOver,
  updateView,
  type UpdateInputs,
} from './update-prompt';

const base: UpdateInputs = {
  state: 'update-ready',
  updatedElsewhere: false,
  kiosk: false,
  deferred: false,
  pendingApply: false,
  snoozed: false,
};

describe('update toast (pwa-brief §5.2)', () => {
  it('offers Reload when idle and Reload when done mid-sale', () => {
    expect(updateView(base)).toBe('ready');
    expect(updateView({ ...base, deferred: true })).toBe('deferred');
    expect(updateView({ ...base, state: 'active' })).toBeNull();
  });

  it('never shows on kiosks, while snoozed, or after Reload when done was tapped', () => {
    expect(updateView({ ...base, kiosk: true })).toBeNull();
    expect(updateView({ ...base, snoozed: true })).toBeNull();
    expect(updateView({ ...base, pendingApply: true, deferred: true })).toBeNull();
  });

  it('says so when another tab applied the update', () => {
    expect(updateView({ ...base, state: 'active', updatedElsewhere: true })).toBe('elsewhere');
    expect(updateView({ ...base, updatedElsewhere: true, kiosk: true })).toBeNull();
  });

  it('applies on its own only after the tap and once the sale clears', () => {
    expect(shouldAutoApply({ state: 'update-ready', pendingApply: true, deferred: true })).toBe(
      false,
    );
    expect(shouldAutoApply({ state: 'update-ready', pendingApply: true, deferred: false })).toBe(
      true,
    );
    expect(shouldAutoApply({ state: 'update-ready', pendingApply: false, deferred: false })).toBe(
      false,
    );
  });

  it('Later lasts at least two hours', () => {
    expect(snoozeOver(null, 0)).toBe(true);
    expect(snoozeOver(1000, 1000 + SNOOZE_MS - 1)).toBe(false);
    expect(snoozeOver(1000, 1000 + SNOOZE_MS)).toBe(true);
  });

  it('treats the KDS and hall board as kiosks', () => {
    expect(isKioskPath('/restaurant/acme/kitchen-display/orders')).toBe(true);
    expect(isKioskPath('/restaurant/acme/kitchen-display/status')).toBe(true);
    expect(isKioskPath('/restaurant/acme/pos')).toBe(false);
    expect(isKioskPath('/display/acme')).toBe(false);
  });
});
