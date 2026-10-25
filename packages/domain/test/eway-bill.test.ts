import { describe, expect, it } from "vitest";
import {
  EWAY_BILL_INTER_STATE_THRESHOLD,
  ewayBillCancellable,
  ewayBillHasPartB,
  ewayBillIntraStateRule,
  ewayBillRequirement,
  ewayBillTransportProblems,
  ewayBillValidityDays,
  ewayBillValidUntil,
  isEwayBillDocNumber,
  isEwayBillNumber,
  isTransporterId,
  isVehicleNumber,
} from "../src";

const goods = (value: number, hsn = "6205") => ({ hsn, value });

describe("ewayBillRequirement: thresholds per state", () => {
  it("inter-state: required only above ₹50,000 (Rule 138: exceeds)", () => {
    expect(EWAY_BILL_INTER_STATE_THRESHOLD).toBe(50_000);
    expect(ewayBillRequirement([goods(50_000)], "27", "29").required).toBe(false);
    const r = ewayBillRequirement([goods(50_000.01)], "27", "29");
    expect(r).toMatchObject({ required: true, interState: true, threshold: 50_000 });
  });

  it("Maharashtra intra-state: ₹1 lakh, not ₹50,000", () => {
    expect(ewayBillRequirement([goods(99_999.99)], "27", "27").required).toBe(false);
    expect(ewayBillRequirement([goods(100_000)], "27", "27").required).toBe(false);
    const r = ewayBillRequirement([goods(100_000.01)], "27", "27");
    expect(r).toMatchObject({ required: true, interState: false, threshold: 100_000 });
    expect(r.note).toMatch(/Maharashtra/);
  });

  it("state codes with or without the leading zero are the same state", () => {
    expect(ewayBillRequirement([goods(60_000)], "7", "07").interState).toBe(false);
    expect(ewayBillIntraStateRule("7").limit).toBe(100_000);
  });

  it("a state without its own rule follows the central ₹50,000", () => {
    expect(ewayBillIntraStateRule("29").limit).toBe(50_000);
    expect(ewayBillRequirement([goods(50_001)], "29", "29").required).toBe(true);
  });

  it("Delhi, Rajasthan, Tamil Nadu: ₹1 lakh within the state", () => {
    for (const s of ["07", "08", "33"]) {
      expect(ewayBillRequirement([goods(90_000)], s, s).required).toBe(false);
      expect(ewayBillRequirement([goods(100_001)], s, s).required).toBe(true);
    }
  });

  it("Kerala and J&K: none within the state; inter-state still applies", () => {
    expect(ewayBillRequirement([goods(500_000)], "32", "32")).toMatchObject({
      required: false,
      threshold: null,
    });
    expect(ewayBillRequirement([goods(500_000)], "32", "33").required).toBe(true);
  });

  it("Gujarat: garments don't count within the state, other goods do", () => {
    const garments = ewayBillRequirement([goods(200_000, "6205")], "24", "24");
    expect(garments).toMatchObject({ required: false, consignmentValue: 0 });
    const mixed = ewayBillRequirement(
      [goods(200_000, "6205"), goods(60_000, "8471")],
      "24",
      "24",
    );
    expect(mixed).toMatchObject({ required: true, consignmentValue: 60_000 });
    // Garments leaving Gujarat are inter-state: they count.
    expect(ewayBillRequirement([goods(60_000, "6205")], "24", "27").required).toBe(true);
  });

  it("notified-goods states: not required, but flagged to check", () => {
    const r = ewayBillRequirement([goods(80_000)], "22", "22");
    expect(r).toMatchObject({ required: false, checkNotifiedGoods: true });
    expect(ewayBillRequirement([goods(10_000)], "22", "22").checkNotifiedGoods).toBe(false);
  });

  it("services (SAC 99) never count, the value is summed to the paisa", () => {
    const r = ewayBillRequirement(
      [goods(0.1), goods(0.2), { hsn: "996331", value: 1_000_000 }],
      "27",
      "29",
    );
    expect(r.consignmentValue).toBe(0.3);
    expect(r.required).toBe(false);
  });
});

describe("ewayBillRequirement: what counts", () => {
  it("the supplier's delivery fee and rounding count once goods move", () => {
    // Goods ₹49,800 with tax + ₹500 untaxed delivery: ₹50,300 inter-state.
    expect(ewayBillRequirement([goods(49_800)], "27", "29").required).toBe(false);
    const r = ewayBillRequirement([goods(49_800)], "27", "29", 500);
    expect(r).toMatchObject({ required: true, consignmentValue: 50_300 });
    // A taxed delivery line (SAC) counts as incidental.
    expect(
      ewayBillRequirement(
        [goods(49_800), { hsn: "996812", value: 590, incidental: true }],
        "27",
        "29",
      ).required,
    ).toBe(true);
    // Over the edge only through the invoice rounding.
    expect(ewayBillRequirement([goods(49_999.6)], "27", "29", 0.4).required).toBe(false);
    expect(ewayBillRequirement([goods(49_999.6)], "27", "29", 0.41).required).toBe(true);
  });

  it("nil-rated or exempt goods never count; a services-only bill moves nothing", () => {
    const r = ewayBillRequirement(
      [goods(40_000), { hsn: "0701", value: 30_000, exempt: true }],
      "27",
      "29",
    );
    expect(r).toMatchObject({ required: false, consignmentValue: 40_000 });
    expect(
      ewayBillRequirement([{ hsn: "998821", value: 90_000 }], "27", "29", 500).consignmentValue,
    ).toBe(0);
  });
});

describe("validity (Rule 138(10))", () => {
  it("regular cargo: one day per 200 km or part; ODC: per 20 km", () => {
    expect(ewayBillValidityDays(0)).toBe(1);
    expect(ewayBillValidityDays(200)).toBe(1);
    expect(ewayBillValidityDays(201)).toBe(2);
    expect(ewayBillValidityDays(656)).toBe(4);
    expect(ewayBillValidityDays(20, "O")).toBe(1);
    expect(ewayBillValidityDays(21, "O")).toBe(2);
  });

  it("ends at 23:59:59 India time, days after the generation day", () => {
    // Generated 25 Oct 2026 10:30 IST, 150 km → valid till 26 Oct 23:59:59 IST.
    const at = new Date("2026-10-25T05:00:00Z");
    expect(ewayBillValidUntil(at, 150).toISOString()).toBe("2026-10-26T18:29:59.000Z");
    // Generated 23:50 IST on the 25th still counts the 25th as day zero.
    const late = new Date("2026-10-25T18:20:00Z");
    expect(ewayBillValidUntil(late, 450).toISOString()).toBe("2026-10-28T18:29:59.000Z");
  });

  it("cancellable for 24 hours after generation", () => {
    const at = new Date("2026-10-25T05:00:00Z");
    expect(ewayBillCancellable(at, new Date("2026-10-26T05:00:00Z"))).toBe(true);
    expect(ewayBillCancellable(at, new Date("2026-10-26T05:00:01Z"))).toBe(false);
    expect(ewayBillCancellable(null)).toBe(false);
  });
});

describe("numbers and transport", () => {
  it("e-way bill numbers are 12 digits", () => {
    expect(isEwayBillNumber("271008683051")).toBe(true);
    expect(isEwayBillNumber(271008683051)).toBe(true);
    expect(isEwayBillNumber("SIMULATED-EWB12")).toBe(false);
    expect(isEwayBillNumber("27100868305")).toBe(false);
  });

  it("vehicle formats the portal accepts", () => {
    for (const v of [
      "KA12KA1234",
      "ka 12 k 1234",
      "KA123456",
      "KAR1234",
      "KA123K1234",
      "KA12KAR1234",
      "TM123456",
      "22BH1234AA",
    ]) {
      expect(isVehicleNumber(v)).toBe(true);
    }
    expect(isVehicleNumber("12345")).toBe(false);
    expect(isVehicleNumber("PVC")).toBe(false);
  });

  it("transporter ids and document numbers", () => {
    expect(isTransporterId("29AKLPM8755F1Z2")).toBe(true);
    expect(isTransporterId("29AKLPM8755F1Z")).toBe(false);
    expect(isEwayBillDocNumber("INV2627/000123")).toBe(true);
    expect(isEwayBillDocNumber("/X")).toBe(false);
    expect(isEwayBillDocNumber("A".repeat(17))).toBe(false);
  });

  it("transport problems follow the portal's rules", () => {
    expect(ewayBillTransportProblems(120, { mode: "1", vehicleNo: "MH12AB1234" })).toEqual([]);
    // Part-A only: a transporter and no vehicle is fine on the road.
    expect(
      ewayBillTransportProblems(120, { mode: "1", transporterId: "29AKLPM8755F1Z2" }),
    ).toEqual([]);
    expect(ewayBillTransportProblems(null, { mode: "1", vehicleNo: "MH12AB1234" })).toEqual([
      "distance_missing",
    ]);
    expect(ewayBillTransportProblems(4001, { mode: "1", vehicleNo: "MH12AB1234" })).toEqual([
      "distance_too_far",
    ]);
    expect(ewayBillTransportProblems(10, { mode: "1" })).toEqual(["transport_missing"]);
    expect(ewayBillTransportProblems(10, { mode: "1", vehicleNo: "X1" })).toContain(
      "vehicle_invalid",
    );
    expect(ewayBillTransportProblems(500, { mode: "2" })).toEqual(["trans_doc_missing"]);
    expect(
      ewayBillTransportProblems(500, { mode: "3", transDocNo: "AWB1", transDocDate: "2026-10-25" }),
    ).toEqual([]);
    expect(ewayBillTransportProblems(10, null)).toEqual(["transport_missing"]);
  });

  it("Part-B is a vehicle or a transport document", () => {
    expect(ewayBillHasPartB({ mode: "1", transporterId: "29AKLPM8755F1Z2" })).toBe(false);
    expect(ewayBillHasPartB({ mode: "1", vehicleNo: "MH12AB1234" })).toBe(true);
    expect(ewayBillHasPartB({ mode: "2", transDocNo: "RR1" })).toBe(true);
  });
});
