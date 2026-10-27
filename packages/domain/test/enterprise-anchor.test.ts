import { describe, expect, it } from "vitest";
import { ENTERPRISE_ANCHOR, enterpriseAnchor } from "../src/billing";

/**
 * RX-52 / F11 (franchise plan decision 3): "Enterprise from ₹2,499 per
 * outlet a month + GST; yearly 10×; custom from 5 outlets". One constant,
 * shown by the plan cards, the Brand HQ wizard and the marketing site.
 */
describe("Enterprise anchor", () => {
  it("is ₹2,499 per outlet a month, yearly 10×, custom from 5 outlets", () => {
    expect(enterpriseAnchor()).toEqual({
      currency: "INR",
      monthly: "2499.00",
      yearly: "24990.00",
      yearlyMonths: 10,
      customFromOutlets: 5,
    });
  });

  it("works the yearly figure out in paise, never floats", () => {
    expect(ENTERPRISE_ANCHOR.perOutletMonthly).toMatch(/^\d+\.\d{2}$/);
    const a = enterpriseAnchor();
    const paise = (d: string) => BigInt(d.replace(".", ""));
    expect(paise(a.yearly)).toBe(paise(a.monthly) * BigInt(a.yearlyMonths));
  });
});
