/**
 * QA P0-5: the tip on a payment. Tips live in `payments.tip_amount`, outside
 * `amount` (so outside the bill, sales and GST). Rows written before that
 * column existed kept the tip only in `receipt.tipAmount`; read it from
 * there when the column is empty. Never negative, rounded to the paisa.
 */
export function paymentTip(p: {
  tipAmount?: unknown;
  receipt?: unknown;
}): number {
  const column = Number(p.tipAmount ?? 0);
  if (Number.isFinite(column) && column > 0) return round2(column);
  const legacy = Number(
    (p.receipt as { tipAmount?: unknown } | null | undefined)?.tipAmount ?? 0,
  );
  return Number.isFinite(legacy) && legacy > 0 ? round2(legacy) : 0;
}

/** A tip from a request body: a finite amount ≥ 0 to the paisa, else 0. */
export function tipFromRequest(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? round2(n) : 0;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
