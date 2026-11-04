/**
 * Product details from a scanned barcode (scan-product-suggestion): which
 * codes may be looked up in the public product databases (Open Food Facts,
 * Open Beauty Facts, Open Products Facts), and how their free-text
 * quantity reads. Shared by the API (which calls out) and the web (which
 * only asks for codes the API would look up).
 */

/** Digits only, 8 to 14 of them (EAN-8, UPC-A, EAN-13, GTIN-14). */
const GTIN_SHAPE = /^\d{8}$|^\d{12,14}$/;

/** The GS1 check digit of `body` (every digit but the check digit). */
function gs1Check(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

/** A GTIN (8, 12, 13 or 14 digits) whose last digit is its GS1 check digit. */
export function isValidGtin(code: string): boolean {
  if (!GTIN_SHAPE.test(code)) return false;
  return gs1Check(code.slice(0, -1)) === Number(code[code.length - 1]);
}

const RESTRICTED_EAN8_PREFIXES = ["0", "2"];
const RESTRICTED_GTIN14_PREFIXES = ["02", "002", "004", "098", "099"];

/**
 * Codes a shop or a scale prints for itself, never a product's own code:
 * an EAN-13 starting `2` (in-store and variable-weight numbers) and a UPC-A
 * starting `2` (random weight) or `4` (in-store), also when written as a
 * 13- or 14-digit code with leading zeros; an EAN-8 starting `0` or `2`
 * (GS1 restricted circulation numbers); and an EAN-13 starting `98` or
 * `99` (coupons and refund receipts, which can carry a shop's own data).
 * Looking one up would only ever find somebody else's product, or send out
 * the shop's data.
 */
export function isRestrictedGtin(code: string): boolean {
  const ean8 = code.length === 8 ? RESTRICTED_EAN8_PREFIXES : [];
  if (ean8.some((p) => code.startsWith(p))) return true;
  const gtin14 = code.padStart(14, "0");
  return RESTRICTED_GTIN14_PREFIXES.some((p) => gtin14.startsWith(p));
}

/**
 * The code to look up, trimmed, or `null` when it isn't one: not 8–14
 * digits, a wrong check digit or an in-store prefix.
 */
export function suggestibleGtin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.trim();
  if (!isValidGtin(code) || isRestrictedGtin(code)) return null;
  return code;
}

/** The units a net quantity is read in (the label's own unit, normalised). */
export const NET_QUANTITY_UNITS = ["g", "kg", "mg", "ml", "l", "cl"] as const;
export type NetQuantityUnit = (typeof NET_QUANTITY_UNITS)[number];

export interface NetQuantity {
  /** As a plain decimal string (`"500"`, `"1.5"`). */
  readonly value: string;
  readonly unit: NetQuantityUnit;
  /** How it reads on a label: `500 g`, `1.5 l`. */
  readonly text: string;
}

const UNIT_ALIASES: Record<string, NetQuantityUnit> = {
  g: "g",
  gm: "g",
  gms: "g",
  gr: "g",
  grm: "g",
  gram: "g",
  grams: "g",
  kg: "kg",
  kgs: "kg",
  mg: "mg",
  ml: "ml",
  l: "l",
  lt: "l",
  ltr: "l",
  litre: "l",
  liter: "l",
  litres: "l",
  liters: "l",
  cl: "cl",
};

/**
 * The net quantity in a product database's free text (`"400 g e"`,
 * `"1,5 L"`, `"70Grm"`), or `null` when it isn't a weight or a volume
 * (`"1 unit"`, `"6 x 33 cl"` multipacks, blanks).
 */
export function parseNetQuantity(raw: unknown): NetQuantity | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim().toLowerCase();
  if (!text || /\d\s*[x×*]\s*\d/.test(text)) return null;
  const m = /^(\d{1,6}(?:[.,]\d{1,3})?)\s*([a-z]+)\.?(?:\s|$|[^a-z])/.exec(
    `${text} `,
  );
  if (!m) return null;
  const unit = UNIT_ALIASES[m[2]!];
  if (!unit) return null;
  const value = String(Number(m[1]!.replace(",", ".")));
  if (value === "0" || value === "NaN") return null;
  return { value, unit, text: `${value} ${unit}` };
}
