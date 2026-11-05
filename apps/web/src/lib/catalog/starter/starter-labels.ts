import { m } from '@ocopus/i18n/messages';
import type { StarterItem, StarterNames } from '@ocopus/domain/starter-library';

/**
 * RX-71: the words around a starter item. Names are data (the library holds
 * en/hi/mr); the rest are messages. Type-only imports, so the library data
 * stays in the chunk the picker loads.
 */

/** A library name in the UI language (English outside hi/mr). */
export function starterLabel(names: StarterNames, locale: string): string {
  return locale === 'hi' ? names.hi : locale === 'mr' ? names.mr : names.name;
}

/** "HSN 1101 · GST 5% · Nil if sold loose", the rate rule or the sizes. */
export function starterTaxLine(item: StarterItem): string {
  const parts = [
    item.valueRule === 'apparel-2500'
      ? `HSN ${item.hsn} · ${m.catalog_starter_rule_apparel()}`
      : item.valueRule === 'footwear-2500'
        ? `HSN ${item.hsn} · ${m.catalog_starter_rule_footwear()}`
        : m.catalog_starter_meta({ hsn: item.hsn, rate: String(item.gst) }),
  ];
  if (item.note === 'loose-nil') parts.push(m.catalog_starter_note_loose());
  if (item.note === 'no-itc') parts.push(m.catalog_starter_note_no_itc());
  if (item.soldBy === 'weight') parts.push(m.catalog_starter_per_kg());
  for (const axis of item.axes ?? []) {
    parts.push(m.catalog_starter_sizes({ sizes: axis.values.join(', ') }));
  }
  return parts.join(' · ');
}
