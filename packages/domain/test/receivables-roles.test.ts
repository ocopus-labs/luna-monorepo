import { describe, expect, it } from "vitest";
import {
  USER_ROLES,
  canManageReceivables,
  canRecordReceivableReceipts,
  canSeeReceivables,
  canVoidCustomerReceipt,
} from "../src";

describe("receivables roles (RX-31, QA-F3 ACC-3)", () => {
  it("credit terms: MANAGER and above only", () => {
    expect(canManageReceivables(USER_ROLES.MANAGER)).toBe(true);
    expect(canManageReceivables(USER_ROLES.RESTAURANT_OWNER)).toBe(true);
    expect(canManageReceivables(USER_ROLES.ACCOUNTANT)).toBe(false);
    expect(canManageReceivables(USER_ROLES.STAFF)).toBe(false);
  });

  it("receipts and applying an advance: MANAGER+ and ACCOUNTANT, never STAFF", () => {
    expect(canRecordReceivableReceipts(USER_ROLES.MANAGER)).toBe(true);
    expect(canRecordReceivableReceipts(USER_ROLES.FRANCHISE_OWNER)).toBe(true);
    expect(canRecordReceivableReceipts(USER_ROLES.ACCOUNTANT)).toBe(true);
    expect(canRecordReceivableReceipts(USER_ROLES.STAFF)).toBe(false);
    expect(canRecordReceivableReceipts(null)).toBe(false);
  });

  it("RX-31b: voiding a receipt: MANAGER and above only", () => {
    expect(canVoidCustomerReceipt(USER_ROLES.MANAGER)).toBe(true);
    expect(canVoidCustomerReceipt(USER_ROLES.RESTAURANT_OWNER)).toBe(true);
    expect(canVoidCustomerReceipt(USER_ROLES.ACCOUNTANT)).toBe(false);
    expect(canVoidCustomerReceipt(USER_ROLES.STAFF)).toBe(false);
    expect(canVoidCustomerReceipt(null)).toBe(false);
  });

  it("reading balances: MANAGER+ and ACCOUNTANT", () => {
    expect(canSeeReceivables(USER_ROLES.ACCOUNTANT)).toBe(true);
    expect(canSeeReceivables(USER_ROLES.STAFF)).toBe(false);
  });
});
