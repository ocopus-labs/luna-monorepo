import { describe, expect, it } from "vitest";
import {
  EINVOICE_DEADLINE_DEFAULTS,
  einvoiceDeadlineOf,
  einvoiceDeadlineSettingsOf,
  einvoiceOfflineAgeDays,
  einvoiceOfflineStage,
  einvoiceWindowStart,
  isB2bServerOrder,
} from "../src";

const tax = (einvoice: unknown, over: Record<string, unknown> = {}) => ({
  enabled: true,
  regime: "gst_india",
  gstConfig: { eInvoiceEnabled: true, einvoice },
  ...over,
});

describe("einvoiceDeadlineSettingsOf", () => {
  it("applies only to e-invoicing GST businesses at AATO ₹10 crore or more", () => {
    expect(
      einvoiceDeadlineSettingsOf(tax({ aatoBand: "10cr_plus" })).applies,
    ).toBe(true);
    expect(
      einvoiceDeadlineSettingsOf(tax({ aatoBand: "5cr_to_10cr" })).applies,
    ).toBe(false);
    expect(
      einvoiceDeadlineSettingsOf(tax({ aatoBand: "under_5cr" })).applies,
    ).toBe(false);
    expect(einvoiceDeadlineSettingsOf(tax({})).applies).toBe(false);
    expect(
      einvoiceDeadlineSettingsOf(
        tax({ aatoBand: "10cr_plus" }, { enabled: false }),
      ).applies,
    ).toBe(false);
    expect(
      einvoiceDeadlineSettingsOf(
        tax({ aatoBand: "10cr_plus" }, { regime: "vat_uk" }),
      ).applies,
    ).toBe(false);
    expect(
      einvoiceDeadlineSettingsOf({
        enabled: true,
        regime: "gst_india",
        gstConfig: {
          eInvoiceEnabled: false,
          einvoice: { aatoBand: "10cr_plus" },
        },
      }).applies,
    ).toBe(false);
    expect(einvoiceDeadlineSettingsOf(null).applies).toBe(false);
  });

  it("defaults to 30 / 20 and clamps what is stored", () => {
    const d = einvoiceDeadlineSettingsOf(tax({ aatoBand: "10cr_plus" }));
    expect(d.reportingDeadlineDays).toBe(
      EINVOICE_DEADLINE_DEFAULTS.reportingDeadlineDays,
    );
    expect(d.warnAfterDays).toBe(EINVOICE_DEADLINE_DEFAULTS.warnAfterDays);
    const big = einvoiceDeadlineSettingsOf(
      tax({ reportingDeadlineDays: 90, warnAfterDays: 80 }),
    );
    expect(big.reportingDeadlineDays).toBe(30);
    expect(big.warnAfterDays).toBe(29);
    const junk = einvoiceDeadlineSettingsOf(
      tax({ reportingDeadlineDays: "7", warnAfterDays: 0 }),
    );
    expect(junk.reportingDeadlineDays).toBe(30);
    expect(junk.warnAfterDays).toBe(1);
  });
});

describe("einvoiceDeadlineOf", () => {
  const s = { reportingDeadlineDays: 30, warnAfterDays: 20 };

  it("counts the document date as day 1 (1 April reportable through 30 April)", () => {
    expect(einvoiceDeadlineOf("2025-04-01", "2025-04-30", s)).toMatchObject({
      lastDay: "2025-04-30",
      daysLeft: 0,
      ageDays: 29,
      stage: "warn",
    });
    expect(einvoiceDeadlineOf("2025-04-01", "2025-05-01", s)).toMatchObject({
      daysLeft: -1,
      stage: "expired",
    });
  });

  it("warns from day 20 of age, not before", () => {
    expect(einvoiceDeadlineOf("2026-10-01", "2026-10-20", s).stage).toBe("ok");
    expect(einvoiceDeadlineOf("2026-10-01", "2026-10-21", s)).toMatchObject({
      ageDays: 20,
      daysLeft: 9,
      stage: "warn",
    });
  });

  it("crosses month, FY (31 March → 1 April) and leap-day boundaries by calendar days", () => {
    // FY 2025-26 invoice of 31 March 2026: same 30-day rule into the new FY.
    expect(einvoiceDeadlineOf("2026-03-31", "2026-04-29", s)).toMatchObject({
      lastDay: "2026-04-29",
      daysLeft: 0,
    });
    expect(einvoiceDeadlineOf("2028-02-15", "2028-03-01", s).ageDays).toBe(15);
    expect(einvoiceDeadlineOf("2028-02-15", "2028-03-15", s).lastDay).toBe(
      "2028-03-15",
    );
  });

  it("refuses a malformed date", () => {
    expect(() => einvoiceDeadlineOf("1/4/2025", "2025-04-02", s)).toThrow(
      RangeError,
    );
  });

  it("window start keeps expired documents for the grace period", () => {
    expect(einvoiceWindowStart("2026-10-31", s)).toBe("2026-09-02");
    expect(einvoiceWindowStart("2026-10-31", s, 0)).toBe("2026-10-02");
  });
});

describe("offline B2B policy", () => {
  const DAY = 86_400_000;
  const now = Date.UTC(2026, 9, 24, 12);

  it("is ok with nothing unsynced, warns at day 3, blocks at day 20", () => {
    expect(einvoiceOfflineStage(null, now)).toBe("ok");
    expect(einvoiceOfflineStage(now - 3 * DAY + 1, now)).toBe("ok");
    expect(einvoiceOfflineStage(now - 3 * DAY, now)).toBe("warn");
    expect(einvoiceOfflineStage(now - 20 * DAY + 1, now)).toBe("warn");
    expect(einvoiceOfflineStage(now - 20 * DAY, now)).toBe("block");
    expect(einvoiceOfflineAgeDays(now - 4.5 * DAY, now)).toBe(4);
    expect(einvoiceOfflineAgeDays(now + DAY, now)).toBe(0);
  });

  it("reads B2B from the server stamp or flag only", () => {
    expect(isB2bServerOrder({ einvoiceStatus: "pending" })).toBe(true);
    expect(isB2bServerOrder({ einvoiceStatus: "failed" })).toBe(true);
    expect(isB2bServerOrder({ b2b: true })).toBe(true);
    expect(isB2bServerOrder({ einvoiceStatus: "registered" })).toBe(false);
    expect(isB2bServerOrder({ einvoiceStatus: null })).toBe(false);
    expect(isB2bServerOrder(null)).toBe(false);
  });
});
