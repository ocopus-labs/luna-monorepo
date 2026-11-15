/**
 * CQ-21 (V-33): the purchase order form's lines, folded by style. Sizes and
 * colours of one catalogue product ordered on the grid are one block: a
 * header with the product name and one HSN + GST rate for the style, and
 * the variant rows under it (collapsed until opened), instead of one tall
 * row per variant each repeating HSN and GST. Pure; no money here.
 */

export interface GroupableLine {
  key: string;
  item: { name: string };
  variant?: { catalogItemId: string; variantId: string | null; label: string };
  hsn: string;
  gst: string;
}

export interface PoLineEntry<L> {
  kind: 'line';
  key: string;
  line: L;
  index: number;
}

export interface PoStyleEntry<L> {
  kind: 'style';
  /** `style:<catalogItemId>`. */
  key: string;
  catalogItemId: string;
  name: string;
  items: { line: L; index: number; variantLabel: string }[];
}

export type PoEntry<L> = PoLineEntry<L> | PoStyleEntry<L>;

const SEP = ' · ';

/** "Cotton kurta · M / White" → name "Cotton kurta", variant "M / White". */
export function splitVariantLabel(label: string): { name: string; variant: string } {
  const at = label.lastIndexOf(SEP);
  return at > 0
    ? { name: label.slice(0, at), variant: label.slice(at + SEP.length) }
    : { name: label, variant: label };
}

/**
 * Lines in order of first appearance; two or more variant lines of the same
 * catalogue product become one style entry (at the first one's place). A
 * product with one variant line, and every stock-item line, stays a line.
 */
export function groupPoLines<L extends GroupableLine>(lines: readonly L[]): PoEntry<L>[] {
  const count = new Map<string, number>();
  for (const l of lines) {
    if (l.variant)
      count.set(l.variant.catalogItemId, (count.get(l.variant.catalogItemId) ?? 0) + 1);
  }
  const out: PoEntry<L>[] = [];
  const styles = new Map<string, PoStyleEntry<L>>();
  lines.forEach((line, index) => {
    const id = line.variant?.catalogItemId;
    if (!id || (count.get(id) ?? 0) < 2) {
      out.push({ kind: 'line', key: line.key, line, index });
      return;
    }
    const parts = splitVariantLabel(line.variant!.label);
    let style = styles.get(id);
    if (!style) {
      style = { kind: 'style', key: `style:${id}`, catalogItemId: id, name: parts.name, items: [] };
      styles.set(id, style);
      out.push(style);
    }
    style.items.push({ line, index, variantLabel: parts.variant });
  });
  return out;
}

/** Every line of the style has the same HSN and the same GST rate. */
export function taxShared<L extends GroupableLine>(style: PoStyleEntry<L>): boolean {
  const [first] = style.items;
  return (
    !!first &&
    style.items.every((x) => x.line.hsn === first.line.hsn && x.line.gst === first.line.gst)
  );
}
