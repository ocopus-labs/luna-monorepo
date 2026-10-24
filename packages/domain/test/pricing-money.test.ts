import { describe, expect, it } from "vitest";
import {
  SERVICE_CHARGE_ORDER_TYPES,
  calculateTaxForOrder,
  priceOrder,
  serviceChargeApplies,
} from "../src/pricing";
import { DEFAULT_TAX_SETTINGS } from "../src/pricing-tax-types";

const GST = {
  mode: "regime" as const,
  regime: "gst_india" as const,
  regionCode: "MH",
};

describe("GST per tax head (QA P2-3: won't fix, per-head rounding is statutory)", () => {
  it("₹295 at 5 %: CGST and SGST are each 2.5 % of the taxable value, rounded on their own", () => {
    const p = priceOrder({
      lines: [{ id: "a", name: "Paneer", amount: 295, taxRate: 5 }],
      tax: GST,
    });
    const c = p.taxBreakdown!.items[0].components;
    expect(c.map((x) => [x.name, x.amount])).toEqual([
      ["CGST", 7.38],
      ["SGST", 7.38],
    ]);
    expect(p.taxAmount).toBe(14.76);
    expect(p.total).toBe(309.76);
  });

  it("the two heads are always equal intra-state, and the tax is their sum", () => {
    for (const rate of [5, 12, 18]) {
      for (let paise = 1; paise <= 50_000; paise += 7) {
        const taxable = paise / 100;
        const b = calculateTaxForOrder(
          [{ id: "x", name: "x", customTaxRate: rate, taxableValue: taxable }],
          {
            ...DEFAULT_TAX_SETTINGS,
            enabled: true,
            regime: "gst_india",
            regionCode: "MH",
          },
        );
        const [cg, sg] = b.items[0].components;
        expect(cg.amount).toBe(sg.amount);
        expect(cg.amount).toBe(
          Math.round(((taxable * rate) / 2 / 100) * 100) / 100,
        );
        expect(Math.round(b.totalTax * 100)).toBe(
          Math.round(cg.amount * 100) * 2,
        );
      }
    }
  });
});

describe("QA P0-4: service charge by order type", () => {
  const lines = [{ id: "a", name: "Thali", amount: 200, taxRate: 5 }];

  it("dine-in (and ORD-1 service, as appointment checkouts were dine-in) are the only charged types", () => {
    expect(SERVICE_CHARGE_ORDER_TYPES).toEqual(["dine_in", "service"]);
    expect(serviceChargeApplies("dine_in")).toBe(true);
    expect(serviceChargeApplies("service")).toBe(true);
    for (const t of ["takeaway", "online", "delivery", "counter", "", null, undefined]) {
      expect(serviceChargeApplies(t)).toBe(false);
    }
  });

  it("a dine-in order takes the rate; takeaway, online and delivery take none", () => {
    const dine = priceOrder({
      lines,
      serviceChargeRate: 10,
      orderType: "dine_in",
      tax: GST,
    });
    expect(dine.serviceCharge).toBe(20);
    expect(dine.serviceChargeRate).toBe(10);
    // Tax on the subtotal + service charge: 220 × 5 % = 11.
    expect(dine.taxAmount).toBe(11);
    expect(dine.total).toBe(231);
    for (const orderType of ["takeaway", "online", "delivery"]) {
      const p = priceOrder({
        lines,
        serviceChargeRate: 10,
        orderType,
        tax: GST,
      });
      expect(p.serviceCharge).toBe(0);
      expect(p.serviceChargeRate).toBeUndefined();
      expect(p.total).toBe(210);
    }
  });

  it("a flat charge follows the same rule", () => {
    expect(
      priceOrder({
        lines,
        flatServiceCharge: 15,
        orderType: "takeaway",
        tax: GST,
      }).serviceCharge,
    ).toBe(0);
    expect(
      priceOrder({
        lines,
        flatServiceCharge: 15,
        orderType: "dine_in",
        tax: GST,
      }).serviceCharge,
    ).toBe(15);
  });

  it("no order type keeps the rate as passed (a re-price of an existing order)", () => {
    expect(
      priceOrder({ lines, serviceChargeRate: 10, tax: GST }).serviceCharge,
    ).toBe(20);
    expect(
      priceOrder({ lines, serviceChargeRate: 10, orderType: null, tax: GST })
        .serviceCharge,
    ).toBe(20);
  });
});

describe("QA P1-9: default SAC for food service", () => {
  it("restaurants, cafes, bars and food trucks file unlabelled lines under 996331", async () => {
    const { defaultHsnFor, RESTAURANT_SERVICE_SAC } =
      await import("../src/onboarding");
    expect(RESTAURANT_SERVICE_SAC).toBe("996331");
    for (const t of ["restaurant", "cafe", "bar", "food_truck"])
      expect(defaultHsnFor(t)).toBe("996331");
    for (const t of ["salon", "retail", "", null, undefined])
      expect(defaultHsnFor(t)).toBeNull();
  });
});
