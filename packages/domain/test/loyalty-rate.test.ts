import { describe, expect, it } from "vitest";
import {
  LOYALTY_RETURN_WARN_PCT,
  OFFLINE_REFUSED_COMMAND_KINDS,
  loyaltyReturnHigh,
  loyaltyReturnPct,
  offlineRefusalCode,
} from "../src";

/** CQ-26 (CE-13): the effective "N% back" and the warning line. */
describe("loyaltyReturnPct", () => {
  it("is points per unit × the value of a point, in percent", () => {
    expect(loyaltyReturnPct(0.1, 1)).toBe(10);
    expect(loyaltyReturnPct(1, 0.25)).toBe(25);
    expect(loyaltyReturnPct(0.05, 0.5)).toBe(2.5);
    expect(loyaltyReturnPct(1, 0.01)).toBe(1);
    expect(loyaltyReturnPct(0, 1)).toBe(0);
  });

  it("rounds to two places without float noise", () => {
    expect(loyaltyReturnPct(0.1, 0.3)).toBe(3);
    expect(loyaltyReturnPct(0.3333, 0.1)).toBe(3.33);
  });

  it("is null for a missing or negative number", () => {
    expect(loyaltyReturnPct(Number.NaN, 1)).toBeNull();
    expect(loyaltyReturnPct(1, Number.POSITIVE_INFINITY)).toBeNull();
    expect(loyaltyReturnPct(-1, 1)).toBeNull();
  });

  it("warns only above 5%", () => {
    expect(LOYALTY_RETURN_WARN_PCT).toBe(5);
    expect(loyaltyReturnHigh(5)).toBe(false);
    expect(loyaltyReturnHigh(5.01)).toBe(true);
    expect(loyaltyReturnHigh(10)).toBe(true);
    expect(loyaltyReturnHigh(null)).toBe(false);
  });
});

describe("order.attachCustomer offline", () => {
  it("is refused with its own code", () => {
    expect(OFFLINE_REFUSED_COMMAND_KINDS).toContain("order.attachCustomer");
    expect(offlineRefusalCode("order.attachCustomer")).toBe(
      "ORDER_CUSTOMER_OFFLINE_NOT_ALLOWED",
    );
  });
});
