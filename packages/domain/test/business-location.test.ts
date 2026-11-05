import { describe, expect, it } from "vitest";
import {
  LOCATION_SOURCES,
  STORED_LOCATION_SOURCES,
  businessPinMeta,
  checkBusinessPin,
  isLocationSource,
  isStoredLocationSource,
  pincodeRegions,
  storedAccuracyM,
} from "../src";

/** MAP-3: how a pin was set, and the re-geocode report's checks. */

describe("location sources", () => {
  it("clients send one of four; the column also holds geocoded", () => {
    expect(LOCATION_SOURCES).toEqual(["search", "gps", "pin", "typed"]);
    expect(STORED_LOCATION_SOURCES).toEqual([
      "search",
      "gps",
      "pin",
      "typed",
      "geocoded",
    ]);
    expect(isLocationSource("gps")).toBe(true);
    expect(isLocationSource("geocoded")).toBe(false);
    expect(isStoredLocationSource("geocoded")).toBe(true);
    expect(isStoredLocationSource("mapbox")).toBe(false);
  });

  it("keeps an accuracy only for a GPS fix, rounded and in range", () => {
    expect(storedAccuracyM("gps", 12.6)).toBe(13);
    expect(storedAccuracyM("gps", 0)).toBe(0);
    expect(storedAccuracyM("pin", 12)).toBeNull();
    expect(storedAccuracyM("gps", -1)).toBeNull();
    expect(storedAccuracyM("gps", 100_001)).toBeNull();
    expect(storedAccuracyM("gps", Number.NaN)).toBeNull();
    expect(storedAccuracyM("gps", null)).toBeNull();
  });
});

describe("checkBusinessPin", () => {
  const pune = { lat: 18.559_12, lng: 73.786_44 };
  const check = (
    point: { lat: number; lng: number } | null,
    pincode = "411045",
    country = "IN",
  ) => checkBusinessPin({ point, pincode, country });

  it("a precise pin inside its PIN code circle is ok", () => {
    expect(check(pune)).toBe("ok");
    expect(check({ lat: 28.6139, lng: 77.209 }, "110001")).toBe("ok");
    expect(check({ lat: 12.9716, lng: 77.5946 }, "560001")).toBe("ok");
    expect(check({ lat: 34.0837, lng: 74.7973 }, "190001")).toBe("ok");
  });

  it("no pin, or 0,0, is missing", () => {
    expect(check(null)).toBe("missing");
    expect(check({ lat: 0, lng: 0 })).toBe("missing");
    expect(check({ lat: Number.NaN, lng: 73 })).toBe("missing");
  });

  it("the old picker start and the India centroids are defaults", () => {
    expect(check({ lat: 22.5, lng: 79 })).toBe("default");
    expect(check({ lat: 20.5937, lng: 78.9629 })).toBe("default");
    expect(check({ lat: 22.351_114_8, lng: 78.667_742_8 })).toBe("default");
    expect(check({ lat: 22.51, lng: 79.01 })).toBe("default");
  });

  it("an Indian address pinned outside India", () => {
    expect(check({ lat: 51.5072, lng: -0.1276 })).toBe("outside_india");
  });

  it("a pin far from the states of its PIN code", () => {
    // A Pune PIN (41…, Maharashtra) pinned in Delhi.
    expect(check({ lat: 28.6139, lng: 77.209 }, "411045")).toBe(
      "pincode_mismatch",
    );
    // A Delhi PIN pinned in Chennai.
    expect(check({ lat: 13.0827, lng: 80.2707 }, "110001")).toBe(
      "pincode_mismatch",
    );
  });

  it("a pin near a state border still passes (25 km slack)", () => {
    // Belagavi (Karnataka, 590…) is close to the Maharashtra/Goa line.
    expect(check({ lat: 15.8497, lng: 74.4977 }, "590001")).toBe("ok");
  });

  it("two decimals or fewer is a city, not a building", () => {
    expect(check({ lat: 18.52, lng: 73.85 })).toBe("coarse");
    expect(check({ lat: 18.5, lng: 73.9 })).toBe("coarse");
  });

  it("no PIN or an Army Postal Service PIN skips the circle check", () => {
    expect(check({ lat: 28.6139, lng: 77.209 }, "")).toBe("ok");
    expect(check({ lat: 28.6139, lng: 77.209 }, "900001")).toBe("ok");
    expect(pincodeRegions("900001")).toBeNull();
    expect(pincodeRegions("41104")).toBeNull();
    expect(pincodeRegions("411045")).toEqual(["maharashtra", "goa"]);
  });

  it("outside India only the default and coarse checks apply", () => {
    const dubai = { lat: 25.2048, lng: 55.2708 };
    expect(
      checkBusinessPin({ point: dubai, country: "AE", pincode: null }),
    ).toBe("ok");
    expect(
      checkBusinessPin({
        point: { lat: 25.2, lng: 55.27 },
        country: "AE",
        pincode: null,
      }),
    ).toBe("coarse");
  });
});

describe("businessPinMeta", () => {
  it("reads the columns off a business payload, unknowns as null", () => {
    expect(
      businessPinMeta({ locationSource: "gps", locationAccuracyM: 14 }),
    ).toEqual({
      source: "gps",
      accuracyM: 14,
    });
    expect(
      businessPinMeta({ locationSource: "geocoded", locationAccuracyM: 14 }),
    ).toEqual({
      source: "geocoded",
      accuracyM: null,
    });
    expect(businessPinMeta({ locationSource: "nope" })).toEqual({
      source: null,
      accuracyM: null,
    });
    expect(businessPinMeta(null)).toEqual({ source: null, accuracyM: null });
  });
});
