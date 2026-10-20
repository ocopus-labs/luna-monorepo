import { describe, expect, it } from "vitest";
import { priceOrder } from "../src/pricing";
import {
  computeSplitShare,
  splitState,
  storedSplitOf,
  type SplitOrderInput,
  type SplitPriorPayment,
  type SplitShare,
} from "../src/split-bill";

/**
 * Split bill (QA P2-1): shares of one order, as payments on that order.
 * Every share's components add up to the order's own figures to the paisa,
 * CGST and SGST stay separate amounts, and the completing split meets the
 * balance due exactly.
 */

const GST = {
  mode: "regime" as const,
  regime: "gst_india" as const,
  regionCode: "MH",
};
const LINES = [
  { id: "l1", name: "Paneer Tikka", quantity: 1, totalPrice: 285, taxRate: 5 },
  { id: "l2", name: "Butter Naan", quantity: 3, totalPrice: 195, taxRate: 5 },
  { id: "l3", name: "Masala Chai", quantity: 2, totalPrice: 98, taxRate: 5 },
];

function order(
  opts: { discount?: number; service?: number; flat?: boolean } = {},
) {
  const pricing = priceOrder({
    lines: LINES.map((l) => ({
      id: l.id,
      name: l.name,
      amount: l.totalPrice,
      taxRate: l.taxRate,
    })),
    ...(opts.discount
      ? { discount: { type: "fixed" as const, value: opts.discount } }
      : {}),
    serviceChargeRate: opts.service ?? 10,
    orderType: "dine_in",
    tax: opts.flat ? { mode: "flat" as const } : GST,
  });
  return {
    lines: LINES.map((l) => ({ ...l, status: "pending" })),
    pricing,
    balanceDue: pricing.total,
  } satisfies SplitOrderInput;
}

/** Pay a share: the order's balance goes down, the share is remembered. */
function pay<T extends SplitOrderInput>(
  o: T,
  prior: SplitPriorPayment[],
  share: SplitShare,
): T {
  prior.push({ amount: share.total, split: share });
  return {
    ...o,
    balanceDue: Math.round((o.balanceDue - share.total) * 100) / 100,
  };
}

const sum = (xs: number[]) =>
  Math.round(xs.reduce((s, x) => s + x, 0) * 100) / 100;
const comp = (shares: SplitShare[], name: string) =>
  sum(shares.map((s) => s.taxLines.find((t) => t.name === name)?.amount ?? 0));

function expectAddsUp(o: ReturnType<typeof order>, shares: SplitShare[]) {
  expect(sum(shares.map((s) => s.total))).toBe(o.pricing.total);
  expect(sum(shares.map((s) => s.subtotal))).toBe(o.pricing.subtotal);
  expect(sum(shares.map((s) => s.serviceCharge))).toBe(o.pricing.serviceCharge);
  expect(sum(shares.map((s) => s.discount))).toBe(o.pricing.discountAmount);
  for (const [name, amount] of Object.entries(
    o.pricing.taxBreakdown?.componentTotals ?? {},
  )) {
    expect(comp(shares, name), name).toBe(Math.round(amount * 100) / 100);
  }
}

describe("split bill: equal parts", () => {
  it("3 ways: two equal shares, the third takes what is left of every component", () => {
    let o = order({ discount: 50 });
    const prior: SplitPriorPayment[] = [];
    const shares: SplitShare[] = [];
    for (let part = 1; part <= 3; part++) {
      const r = computeSplitShare(o, prior, { mode: "equal", parts: 3 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.share).toMatchObject({
        mode: "equal",
        part,
        parts: 3,
        final: part === 3,
      });
      // CGST and SGST are separate lines, each rounded to the paisa.
      expect(r.share.taxLines.map((t) => t.name)).toEqual(["CGST", "SGST"]);
      for (const t of r.share.taxLines)
        expect(Math.round(t.amount * 100)).toBe(t.amount * 100);
      shares.push(r.share);
      o = pay(o, prior, r.share);
    }
    expect(o.balanceDue).toBe(0);
    expectAddsUp(order({ discount: 50 }), shares);
    // The first two are the same; the last differs by paise at most.
    expect(shares[0]!.total).toBe(shares[1]!.total);
    expect(Math.abs(shares[2]!.total - shares[0]!.total)).toBeLessThan(0.05);
  });

  it("once split 3 ways, the count can't change, and nothing is left after the last part", () => {
    let o = order();
    const prior: SplitPriorPayment[] = [];
    const first = computeSplitShare(o, prior, { mode: "equal", parts: 3 });
    if (!first.ok) throw new Error("expected a share");
    o = pay(o, prior, first.share);
    expect(computeSplitShare(o, prior, { mode: "equal", parts: 2 })).toEqual({
      ok: false,
      code: "SPLIT_MODE_MISMATCH",
    });
    expect(
      computeSplitShare(o, prior, {
        mode: "items",
        lines: [{ lineId: "l1", quantity: 1 }],
      }),
    ).toEqual({
      ok: false,
      code: "SPLIT_MODE_MISMATCH",
    });
    for (let i = 0; i < 2; i++) {
      const r = computeSplitShare(o, prior, { mode: "equal", parts: 3 });
      if (!r.ok) throw new Error("expected a share");
      o = pay(o, prior, r.share);
    }
    expect(computeSplitShare(o, prior, { mode: "equal", parts: 3 })).toEqual({
      ok: false,
      code: "SPLIT_ALREADY_PAID",
    });
  });

  it("a plain payment already on the bill: no split", () => {
    const o = { ...order(), balanceDue: 100 };
    expect(
      computeSplitShare(o, [{ amount: 50, split: null }], {
        mode: "equal",
        parts: 2,
      }),
    ).toEqual({
      ok: false,
      code: "SPLIT_NOT_AVAILABLE",
    });
  });

  it("the bill changed (a refund put money back): the last part no longer meets the balance", () => {
    let o = order();
    const prior: SplitPriorPayment[] = [];
    const r = computeSplitShare(o, prior, { mode: "equal", parts: 2 });
    if (!r.ok) throw new Error("expected a share");
    o = pay(o, prior, r.share);
    expect(
      computeSplitShare({ ...o, balanceDue: o.balanceDue + 10 }, prior, {
        mode: "equal",
        parts: 2,
      }),
    ).toEqual({ ok: false, code: "SPLIT_BALANCE_MISMATCH" });
  });
});

describe("split bill: by item", () => {
  it("each guest pays their items with their share of service charge and each tax head", () => {
    const full = order({ discount: 50 });
    let o: SplitOrderInput = full;
    const prior: SplitPriorPayment[] = [];
    const a = computeSplitShare(o, prior, {
      mode: "items",
      lines: [{ lineId: "l1", quantity: 1 }],
    });
    if (!a.ok) throw new Error("expected a share");
    expect(a.share.lines).toEqual([
      { lineId: "l1", name: "Paneer Tikka", quantity: 1, amount: 285 },
    ]);
    expect(a.share.final).toBe(false);
    // Its own line's tax, per head: the stored per-line breakdown.
    const l1 = full.pricing.taxBreakdown!.items.find((i) => i.itemId === "l1")!;
    expect(a.share.taxLines).toEqual(
      l1.components.map((c) => ({ name: c.name, amount: c.amount })),
    );
    o = pay(o, prior, a.share);

    // Two of the three naan: two thirds of that line.
    const b = computeSplitShare(o, prior, {
      mode: "items",
      lines: [{ lineId: "l2", quantity: 2 }],
    });
    if (!b.ok) throw new Error("expected a share");
    expect(b.share.lines?.[0]).toMatchObject({ quantity: 2, amount: 130 });
    o = pay(o, prior, b.share);

    // What is left is one naan and the chai: that split completes the bill.
    const state = splitState(o, prior);
    expect(state.lines.map((l) => [l.lineId, l.paidQuantity])).toEqual([
      ["l1", 1],
      ["l2", 2],
      ["l3", 0],
    ]);
    const c = computeSplitShare(o, prior, {
      mode: "items",
      lines: [
        { lineId: "l2", quantity: 1 },
        { lineId: "l3", quantity: 2 },
      ],
    });
    if (!c.ok) throw new Error("expected a share");
    expect(c.share.final).toBe(true);
    expect(c.share.total).toBe(o.balanceDue);
    o = pay(o, prior, c.share);
    expect(o.balanceDue).toBe(0);
    expectAddsUp(full, [a.share, b.share, c.share]);
  });

  it("refuses a line not on the bill, a paid one, more than is left, or nothing", () => {
    let o: SplitOrderInput = order();
    const prior: SplitPriorPayment[] = [];
    const a = computeSplitShare(o, prior, {
      mode: "items",
      lines: [{ lineId: "l1", quantity: 1 }],
    });
    if (!a.ok) throw new Error("expected a share");
    o = pay(o, prior, a.share);
    for (const lines of [
      [{ lineId: "nope", quantity: 1 }],
      [{ lineId: "l1", quantity: 1 }],
      [{ lineId: "l2", quantity: 4 }],
      [],
    ]) {
      expect(computeSplitShare(o, prior, { mode: "items", lines })).toEqual({
        ok: false,
        code: "SPLIT_LINES_INVALID",
      });
    }
  });

  it("a cancelled line is not on the bill to split", () => {
    const o = order();
    const withCancelled = {
      ...o,
      lines: [
        ...o.lines,
        {
          id: "lx",
          name: "Void",
          quantity: 1,
          totalPrice: 50,
          status: "cancelled",
        },
      ],
    };
    expect(
      computeSplitShare(withCancelled, [], {
        mode: "items",
        lines: [{ lineId: "lx", quantity: 1 }],
      }),
    ).toEqual({ ok: false, code: "SPLIT_LINES_INVALID" });
  });

  it("flat tax: the tax is shared pro-rata to taxable value and still adds up", () => {
    const full = order({ flat: true });
    let o: SplitOrderInput = full;
    const prior: SplitPriorPayment[] = [];
    const a = computeSplitShare(o, prior, {
      mode: "items",
      lines: [{ lineId: "l1", quantity: 1 }],
    });
    if (!a.ok) throw new Error("expected a share");
    o = pay(o, prior, a.share);
    const b = computeSplitShare(o, prior, {
      mode: "items",
      lines: [
        { lineId: "l2", quantity: 3 },
        { lineId: "l3", quantity: 2 },
      ],
    });
    if (!b.ok) throw new Error("expected a share");
    expect(b.share.final).toBe(true);
    expect(sum([a.share.total, b.share.total])).toBe(full.pricing.total);
    expect(sum([a.share.taxAmount, b.share.taxAmount])).toBe(
      full.pricing.taxAmount,
    );
  });
});

describe("storedSplitOf", () => {
  it("reads a payment receipt's split, and nothing else", () => {
    const r = computeSplitShare(order(), [], { mode: "equal", parts: 2 });
    if (!r.ok) throw new Error("expected a share");
    expect(storedSplitOf({ receiptNumber: "R1", split: r.share })).toEqual(
      r.share,
    );
    expect(storedSplitOf({ receiptNumber: "R1" })).toBeNull();
    expect(storedSplitOf({ split: { mode: "thirds" } })).toBeNull();
    expect(storedSplitOf(null)).toBeNull();
  });
});
