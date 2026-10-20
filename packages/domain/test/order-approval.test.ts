import { describe, expect, it } from 'vitest';
import {
  MANAGER_APPROVAL_ACTIONS,
  ORDER_APPROVAL_ACTIONS,
  actsAsManager,
  cancelNeedsApproval,
  isOrderApprovalAction,
  orderActionApproval,
  voidNeedsApproval,
} from '../src/order-approval';
import { offlineCapsFor, DEFAULT_OFFLINE_SETTINGS } from '../src/offline-grant';

describe('order approval policy (QA P1-7)', () => {
  it('lists the actions a PIN token covers', () => {
    expect(ORDER_APPROVAL_ACTIONS).toEqual(['void_after_kot', 'cancel_order']);
    expect(MANAGER_APPROVAL_ACTIONS).toEqual(['discount', 'void_after_kot', 'cancel_order']);
    expect(isOrderApprovalAction('cancel_order')).toBe(true);
    expect(isOrderApprovalAction('discount')).toBe(false);
    expect(isOrderApprovalAction(undefined)).toBe(false);
  });

  it('treats MANAGER and above as managers, fails closed otherwise', () => {
    for (const r of ['manager', 'restaurant_owner', 'franchise_owner', 'super_admin']) {
      expect(actsAsManager(r)).toBe(true);
    }
    for (const r of ['staff', 'accountant', '', null, undefined, 'nobody']) {
      expect(actsAsManager(r)).toBe(false);
    }
  });

  it('a void needs approval only after the KOT, below the void-after-KOT right', () => {
    expect(voidNeedsApproval({ sentToKitchen: false, mayVoidAfterKot: false })).toBe(false);
    expect(voidNeedsApproval({ sentToKitchen: true, mayVoidAfterKot: false })).toBe(true);
    expect(voidNeedsApproval({ sentToKitchen: true, mayVoidAfterKot: true })).toBe(false);
  });

  it('a cancel needs approval when the kitchen has it or it is paid, below MANAGER', () => {
    expect(cancelNeedsApproval({ sentToKitchen: false, paid: false, isManager: false })).toBe(false);
    expect(cancelNeedsApproval({ sentToKitchen: true, paid: false, isManager: false })).toBe(true);
    expect(cancelNeedsApproval({ sentToKitchen: false, paid: true, isManager: false })).toBe(true);
    expect(cancelNeedsApproval({ sentToKitchen: true, paid: true, isManager: true })).toBe(false);
  });

  it('orderActionApproval names the action for a STAFF member and null for a manager', () => {
    expect(orderActionApproval({ action: 'void', role: 'staff', sentToKitchen: true })).toBe('void_after_kot');
    expect(orderActionApproval({ action: 'void', role: 'staff', sentToKitchen: false })).toBeNull();
    expect(orderActionApproval({ action: 'void', role: 'manager', sentToKitchen: true })).toBeNull();
    expect(orderActionApproval({ action: 'cancel', role: 'staff', sentToKitchen: false, paid: true })).toBe(
      'cancel_order',
    );
    expect(orderActionApproval({ action: 'cancel', role: 'staff', sentToKitchen: false })).toBeNull();
    expect(orderActionApproval({ action: 'cancel', role: 'restaurant_owner', sentToKitchen: true })).toBeNull();
  });

  it('matches the offline grant: voidAfterKot is exactly the MANAGER+ right', () => {
    const staff = offlineCapsFor('staff', DEFAULT_OFFLINE_SETTINGS)!;
    const manager = offlineCapsFor('manager', DEFAULT_OFFLINE_SETTINGS)!;
    expect(staff.voidAfterKot).toBe(actsAsManager('staff'));
    expect(manager.voidAfterKot).toBe(actsAsManager('manager'));
  });
});
