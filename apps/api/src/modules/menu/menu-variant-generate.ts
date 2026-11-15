import { BadRequestException, ConflictException } from '@nestjs/common';
import { assertStyleCodeFree } from 'src/modules/catalog';
import type { MenuItem, MenuItemVariant } from './interfaces';
import {
  VARIANT_LIMITS,
  type GenerateVariantsDto,
  type SetItemVariantsDto,
  type VariantInputDto,
} from './dto/variant.dto';
import { validEan13, withVariantSet } from './menu-variants';

/**
 * RX-13: the variant matrix generator (retail-erp-plan §6 Lane C, retail-plan
 * §2.1). Pure: the service applies it to the draft under the catalog write
 * lock, so every code it checks or allocates is read under that lock.
 *
 * - The matrix is the cartesian product of the axes' values (1–3 axes, up to
 *   `GENERATOR_LIMITS.values` values each, `VARIANT_LIMITS.variants` in all).
 * - Additive: a combination the item already has is kept exactly as it is
 *   (its id, codes, price and MRP); only missing ones are added. An item
 *   with variants must keep its axis keys (adding sizes or colours is fine,
 *   changing what the axes are is the variants editor's job).
 * - SKU from a pattern: `{style}` (the style code) and `{<axis key>}` tokens,
 *   each value upper-cased with only `A–Z 0–9` kept; literal text stays.
 *   Every new SKU must be unique in the set (else the pattern is missing an
 *   axis) and unused by any item or variant of the catalog (409).
 * - Internal EAN-13 barcodes: `20` + a 10-digit in-store sequence + the GS1
 *   check digit (GS1 prefix 20–29 is "restricted circulation": in-store
 *   only, never a GTIN; 20 is the one scales don't use for price-embedded
 *   codes). The sequence continues after the highest `20…` code the catalog
 *   holds, so codes are never handed out twice while the catalog has them.
 * - `price`/`mrp` are absolute per new variant (`null` = the item's); the
 *   effective price may not exceed the effective MRP (`withVariantSet`).
 */

export const GENERATOR_LIMITS = {
  /** Values per axis (retail-plan §2.1: 40). */
  values: 40,
  patternLength: 80,
} as const;

/** The default SKU pattern: the style, then each axis in order. */
export function defaultSkuPattern(axisKeys: readonly string[]): string {
  return ['{style}', ...axisKeys.map((k) => `{${k}}`)].join('-');
}

/** An internal EAN-13 (`20` + 10-digit sequence + check digit). */
export function internalEan13(sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 9_999_999_999) {
    throw new BadRequestException({
      code: 'VARIANT_GEN_BARCODES_EXHAUSTED',
      message: 'This catalog has used every in-store barcode number.',
    });
  }
  const body = `20${String(sequence).padStart(10, '0')}`;
  const sum = [...body]
    .map(Number)
    .reduce((s, d, i) => s + d * (i % 2 === 0 ? 1 : 3), 0);
  return `${body}${(10 - (sum % 10)) % 10}`;
}

const INTERNAL_EAN = /^20\d{11}$/;

/** The highest internal sequence among `codes` (0 = none yet). */
export function lastInternalSequence(codes: Iterable<string>): number {
  let max = 0;
  for (const c of codes) {
    if (!INTERNAL_EAN.test(c) || !validEan13(c)) continue;
    const n = Number(c.slice(2, 12));
    if (n > max) max = n;
  }
  return max;
}

/** One token value in a SKU: upper case, `A–Z 0–9` only. */
export function skuToken(value: string): string {
  return value
    .normalize('NFKD')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

const TOKEN = /\{([a-z][a-z0-9_]{0,31})\}/g;

/** The SKU a pattern gives for one combination; throws on an unknown token. */
export function renderSku(
  pattern: string,
  style: string | undefined,
  values: Readonly<Record<string, string>>,
): string {
  const sku = pattern.replace(TOKEN, (_, key: string) => {
    if (key === 'style') {
      if (!style) {
        throw new BadRequestException({
          code: 'VARIANT_GEN_STYLE_REQUIRED',
          message:
            'The SKU pattern uses {style}, but this item has no style code. Add one or change the pattern.',
        });
      }
      return skuToken(style);
    }
    if (values[key] === undefined) {
      throw new BadRequestException({
        code: 'VARIANT_GEN_SKU_PATTERN',
        message: `The SKU pattern names {${key}}, which is not an axis.`,
        details: { token: key },
      });
    }
    return skuToken(values[key]);
  });
  if (/[{}]/.test(sku)) {
    throw new BadRequestException({
      code: 'VARIANT_GEN_SKU_PATTERN',
      message: 'The SKU pattern has a { or } that is not a token like {size}.',
    });
  }
  return sku.trim();
}

/** Every code (barcode/SKU) the catalog's items and variants carry. */
function catalogCodes(
  items: readonly MenuItem[],
): Map<string, { itemId: string; name: string }> {
  const owner = new Map<string, { itemId: string; name: string }>();
  for (const i of items) {
    const who = { itemId: i.id, name: i.name };
    for (const c of [i.barcode, i.sku]) if (c) owner.set(c, who);
    for (const v of i.variants ?? []) {
      for (const c of [v.barcode, v.sku]) if (c) owner.set(c, who);
    }
  }
  return owner;
}

const comboKey = (keys: readonly string[], values: Record<string, string>) =>
  JSON.stringify(keys.map((k) => (values[k] ?? '').trim().toLowerCase()));

export interface GeneratedVariants {
  item: MenuItem;
  /** Ids of the variants this call added (new combinations). */
  addedIds: string[];
}

/**
 * The item with every missing combination of `dto.axes` added. Throws 400
 * on a broken matrix or pattern, 409 `VARIANT_GEN_CODE_CLASH` on a code
 * another item or variant uses.
 */
export function withGeneratedVariants(
  item: MenuItem,
  dto: GenerateVariantsDto,
  newId: () => string,
  menuItems: readonly MenuItem[],
  opts: {
    /**
     * The highest internal sequence used outside the catalog rows (stock
     * items keep a removed variant's barcode), so a code on a printed tag
     * is never handed to another variant while its stock item holds it.
     */
    usedSequence?: number;
  } = {},
): GeneratedVariants {
  const keys = dto.axes.map((a) => a.key);
  if (keys.length === 0) {
    throw new BadRequestException({
      code: 'VARIANT_GEN_AXES_INVALID',
      message: 'Add at least one axis (size, colour) with its values.',
    });
  }
  if (new Set(keys).size !== keys.length) {
    throw new BadRequestException({
      code: 'VARIANT_GEN_AXES_INVALID',
      message: 'Each axis may appear only once.',
    });
  }
  const existingKeys = (item.variantAxes ?? []).map((a) => a.key);
  if (
    (item.variants?.length ?? 0) > 0 &&
    (existingKeys.length !== keys.length ||
      existingKeys.some((k) => !keys.includes(k)))
  ) {
    throw new BadRequestException({
      code: 'VARIANT_GEN_AXES_CHANGED',
      message: `This item's variants are told apart by ${existingKeys.join(' × ')}. Generate with the same axes, or change them in the variants list.`,
      details: { axes: existingKeys },
    });
  }
  // Keep the item's axis order when it has one (the grid reads it).
  const ordered = existingKeys.length
    ? existingKeys.map((k) => dto.axes.find((a) => a.key === k))
    : dto.axes;
  const axisValues = ordered.map((a) => {
    const seen = new Set<string>();
    const values: string[] = [];
    for (const raw of a.values) {
      const v = typeof raw === 'string' ? raw.trim() : '';
      if (v === '' || v.length > VARIANT_LIMITS.valueLength) {
        throw new BadRequestException({
          code: 'VARIANT_GEN_AXES_INVALID',
          message: `${a.label}: each value needs 1–${VARIANT_LIMITS.valueLength} characters.`,
        });
      }
      if (seen.has(v.toLowerCase())) continue;
      seen.add(v.toLowerCase());
      values.push(v);
    }
    if (values.length === 0 || values.length > GENERATOR_LIMITS.values) {
      throw new BadRequestException({
        code: 'VARIANT_GEN_AXES_INVALID',
        message: `${a.label}: give 1–${GENERATOR_LIMITS.values} values.`,
      });
    }
    return values;
  });

  // The matrix, first axis outermost (rows), in the order typed.
  let matrix: Record<string, string>[] = [{}];
  ordered.forEach((a, i) => {
    matrix = matrix.flatMap((m) =>
      axisValues[i].map((v) => ({ ...m, [a.key]: v })),
    );
  });

  const existing = item.variants ?? [];
  const have = new Map(existing.map((v) => [comboKey(keys, v.values), v]));
  const fresh = matrix.filter((m) => !have.has(comboKey(keys, m)));
  const total = existing.length + fresh.length;
  if (total > VARIANT_LIMITS.variants) {
    throw new BadRequestException({
      code: 'VARIANT_GEN_TOO_MANY',
      message: `That makes ${total} variants; an item can have at most ${VARIANT_LIMITS.variants}.`,
      details: { total, max: VARIANT_LIMITS.variants },
    });
  }
  // MRP 0 is "none of its own": the new variants inherit the item's MRP
  // (an explicit 0 must never lift the item's ceiling, TAX-2).
  const newMrp = dto.mrp != null && dto.mrp > 0 ? dto.mrp : undefined;
  const newPrice = dto.price ?? undefined;
  // What the new variants will sell at and their ceiling, after inheritance.
  const effPrice = newPrice ?? item.price;
  const effMrp = newMrp ?? item.mrp;
  if (effMrp !== undefined && effMrp > 0 && effPrice > effMrp) {
    throw new BadRequestException({
      code: 'VARIANT_GEN_PRICE_ABOVE_MRP',
      message: `The price ${effPrice} is above the MRP ${effMrp}.`,
      details: { price: effPrice, mrp: effMrp },
    });
  }

  const style =
    dto.styleCode !== undefined && dto.styleCode !== null
      ? dto.styleCode.trim() || undefined
      : item.styleCode;
  // CQ-29: a new style code is the catalog's only (callers plan from the
  // whole catalog when the body sets one).
  if (dto.styleCode?.trim()) {
    assertStyleCodeFree(menuItems, item.id, style, item.styleCode);
  }
  const pattern =
    dto.skuPattern === null
      ? null
      : dto.skuPattern?.trim() || defaultSkuPattern(keys);

  const owners = catalogCodes(menuItems.filter((i) => i.id !== item.id));
  // This item's own codes (item + kept variants) count as taken too.
  const ownCodes = new Set(
    [
      item.barcode,
      item.sku,
      ...existing.flatMap((v) => [v.barcode, v.sku]),
    ].filter((c): c is string => !!c),
  );
  let sequence = Math.max(
    lastInternalSequence([...owners.keys(), ...ownCodes]),
    opts.usedSequence ?? 0,
  );

  const skus = new Map<string, string>();
  const clashes: { code: string; item: string }[] = [];
  const added: VariantInputDto[] = fresh.map((values) => {
    const v: VariantInputDto = {
      values,
      sortOrder: matrix.findIndex(
        (m) => comboKey(keys, m) === comboKey(keys, values),
      ),
    };
    if (pattern) {
      const sku = renderSku(pattern, style, values);
      if (!sku || sku.length > VARIANT_LIMITS.codeLength) {
        throw new BadRequestException({
          code: 'VARIANT_GEN_SKU_PATTERN',
          message: `The SKU pattern gives "${sku}" for ${keys.map((k) => values[k]).join(' / ')}: a SKU needs 1–${VARIANT_LIMITS.codeLength} characters.`,
        });
      }
      const twin = skus.get(sku);
      if (twin) {
        throw new BadRequestException({
          code: 'VARIANT_GEN_SKU_NOT_UNIQUE',
          message: `The SKU pattern gives ${sku} to both ${twin} and ${keys.map((k) => values[k]).join(' / ')}. Add the missing axis to the pattern.`,
          details: { sku },
        });
      }
      skus.set(sku, keys.map((k) => values[k]).join(' / '));
      const other = owners.get(sku);
      if (other) clashes.push({ code: sku, item: other.name });
      else if (ownCodes.has(sku)) clashes.push({ code: sku, item: item.name });
      v.sku = sku;
    }
    if (dto.barcode === 'internal') {
      let code: string;
      do {
        code = internalEan13(++sequence);
      } while (owners.has(code) || ownCodes.has(code));
      v.barcode = code;
      v.barcodeFormat = 'EAN13';
    }
    if (newPrice !== undefined) v.price = newPrice;
    if (newMrp !== undefined) v.mrp = newMrp;
    return v;
  });
  const scanned = dto.firstBarcode?.trim();
  if (scanned && added.length) {
    const holder =
      owners.get(scanned)?.name ??
      (ownCodes.has(scanned) || skus.has(scanned) ? item.name : null);
    if (holder) {
      throw new ConflictException({
        code: 'CATALOG_CODE_TAKEN',
        message: `Barcode "${scanned}" is already used by "${holder}"`,
        details: {
          field: 'barcode',
          codes: [scanned],
          code: scanned,
          item: holder,
        },
      });
    }
    added[0].barcode = scanned;
    added[0].barcodeFormat = validEan13(scanned) ? 'EAN13' : null;
  }
  if (clashes.length) {
    throw new ConflictException({
      code: 'VARIANT_GEN_CODE_CLASH',
      message: `${clashes.length === 1 ? 'A SKU' : `${clashes.length} SKUs`} the pattern makes ${clashes.length === 1 ? 'is' : 'are'} already used: ${clashes
        .slice(0, 5)
        .map((c) => `${c.code} (${c.item})`)
        .join(', ')}. Change the pattern or the style code.`,
      details: { codes: clashes.slice(0, 20).map((c) => c.code) },
    });
  }

  const base: MenuItem = { ...item };
  if (style) base.styleCode = style;
  else delete base.styleCode;
  const set: SetItemVariantsDto = {
    axes: ordered.map((a) => ({
      key: a.key,
      label:
        (item.variantAxes ?? []).find((x) => x.key === a.key)?.label ?? a.label,
    })),
    variants: [
      ...existing.map((v: MenuItemVariant): VariantInputDto => ({
        id: v.id,
        values: v.values,
      })),
      ...added,
    ],
  };
  const before = new Set(existing.map((v) => v.id));
  const next = withVariantSet(base, set, newId, menuItems);
  return {
    item: next,
    addedIds: (next.variants ?? [])
      .filter((v) => !before.has(v.id))
      .map((v) => v.id),
  };
}
