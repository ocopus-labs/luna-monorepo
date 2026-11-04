import { describe, expect, it } from "vitest";
import {
  isRestrictedGtin,
  isValidGtin,
  parseNetQuantity,
  suggestibleGtin,
} from "../src/product-suggestion";

describe("product suggestion codes", () => {
  it("accepts real GTINs with a valid check digit", () => {
    expect(isValidGtin("8901058851298")).toBe(true); // EAN-13
    expect(isValidGtin("3017620422003")).toBe(true);
    expect(isValidGtin("036000291452")).toBe(true); // UPC-A
    expect(isValidGtin("96385074")).toBe(true); // EAN-8
    expect(isValidGtin("10012345678902")).toBe(true); // GTIN-14
  });

  it("refuses wrong check digits and other shapes", () => {
    expect(isValidGtin("8901058851299")).toBe(false);
    expect(isValidGtin("1234567")).toBe(false);
    expect(isValidGtin("12345678901")).toBe(false); // 11 digits
    expect(isValidGtin("ABC123456789")).toBe(false);
    expect(suggestibleGtin("8901058851299")).toBeNull();
    expect(suggestibleGtin(42)).toBeNull();
  });

  it("skips in-store and variable-weight prefixes", () => {
    expect(isRestrictedGtin("2000000000008")).toBe(true); // EAN-13 "2"
    expect(isRestrictedGtin("212345678900")).toBe(true); // UPC-A "2"
    expect(isRestrictedGtin("412345678908")).toBe(true); // UPC-A "4"
    expect(isRestrictedGtin("0412345678908")).toBe(true); // the same, as EAN-13
    expect(suggestibleGtin("2000000000008")).toBeNull();
    expect(suggestibleGtin(" 8901058851298 ")).toBe("8901058851298");
    expect(isRestrictedGtin("4006381333931")).toBe(false); // EAN-13 "4" is a real (German) product
    expect(isRestrictedGtin("20123451")).toBe(true); // EAN-8 restricted circulation "2"
    expect(isRestrictedGtin("01234565")).toBe(true); // EAN-8 restricted circulation "0"
    expect(isRestrictedGtin("96385074")).toBe(false); // a real EAN-8
    expect(isRestrictedGtin("9812345678901")).toBe(true); // coupon
    expect(isRestrictedGtin("9912345678900")).toBe(true); // refund receipt
  });
});

describe("parseNetQuantity", () => {
  it("reads weights and volumes", () => {
    expect(parseNetQuantity("400 g e")).toEqual({
      value: "400",
      unit: "g",
      text: "400 g",
    });
    expect(parseNetQuantity("1,5 L")?.text).toBe("1.5 l");
    expect(parseNetQuantity("70Grm")?.text).toBe("70 g");
    expect(parseNetQuantity("500ml")?.text).toBe("500 ml");
    expect(parseNetQuantity("1 kg.")?.text).toBe("1 kg");
  });

  it("ignores counts, multipacks and blanks", () => {
    expect(parseNetQuantity("1 unit")).toBeNull();
    expect(parseNetQuantity("6 x 33 cl")).toBeNull();
    expect(parseNetQuantity("")).toBeNull();
    expect(parseNetQuantity(null)).toBeNull();
    expect(parseNetQuantity("0 g")).toBeNull();
  });
});
