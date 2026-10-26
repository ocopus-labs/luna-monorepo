import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import {
  componentRate,
  inputTaxAccount,
  interBranchAccount,
  outputTaxAccount,
  templateAccount,
} from '../chart-of-accounts';
import {
  ZERO,
  buildLines,
  dec,
  paisa,
  type Dec,
  type DesiredEntry,
  type SignedLine,
} from '../journal-math';
import { rowsValue } from './stock-projection';

/**
 * RX-29: a stock transfer between two outlets in each outlet's own books
 * (two businesses, two journals; retail-erp-plan §6 RX-09/RX-11). Pure. The
 * inventory legs are the stock ledger's own rows (source `transfer_out` at
 * the source's WAC, `transfer_in` at the dispatched cost), so each outlet's
 * Stock in hand stays equal to its stock ledger. Each outlet keeps one
 * account per counterpart, `inter_branch.<other business id>`.
 *
 * **Challan (one GSTIN, RX-09): stock in transit, then a branch balance.**
 *
 *   source  dispatch   Dr Stock in transit   Cr Stock in hand   (out rows)
 *           receipt n  Dr Branch: dest       Cr Stock in transit  (receipt value)
 *           close      Dr Branch: dest       Cr Stock in transit  (what never
 *                      arrived as stock: damaged + short − excess + rounding,
 *                      so transit is back to 0 and Branch: dest = value sent)
 *   dest    receipt n  Dr Stock in hand      Cr Branch: source  (receipt value)
 *           close      Dr Stock transit loss Cr Branch: source  (the same
 *                      damaged + short − excess + rounding: the receiving
 *                      outlet bears the loss)
 *
 * **Invoice (two GSTINs of one entity, RX-11): a deemed sale and purchase.**
 *
 *   source  dispatch   Dr Branch: dest (invoice total)
 *                      Cr Branch transfer sales (taxable), Cr Output tax @ c
 *                      Dr Cost of goods sold, Cr Stock in hand (out rows)
 *           credit note (once issued)
 *                      Dr Branch transfer credit notes (taxable), Dr Output tax
 *                      Cr Branch: dest (credit note total)
 *   dest    receipt n  Dr Stock in hand      Cr Branch: source  (receipt value)
 *           close      Dr Input tax @ c (the invoice's tax less the credit's:
 *                      RX-11's ITC), Dr Stock transit loss (damaged − excess +
 *                      rounding; short pieces are the credit note's), the
 *                      price difference to Branch transfer price difference
 *                      (cost + 10 %; ~0 at WAC), Cr Branch: source up to the
 *                      invoice total less the credit note.
 *
 * **How the branch balances clear.** Once a challan transfer is closed, the
 * source's Branch: dest debit equals the destination's Branch: source credit
 * (both = value sent), so across the pair they net to zero; until then the
 * difference is the goods still in transit. An invoice transfer nets to zero
 * once the source issues the credit note the close valued (the destination
 * takes it at close); until then the difference is that credit note. A
 * consolidated (brand) view adds every outlet's branch accounts and gets 0.
 */

export interface TransferSnapshot {
  id: string;
  /** The source outlet (`stock_transfers.business_id`). */
  businessId: string;
  toBusinessId: string;
  fromName: string | null;
  toName: string | null;
  documentKind: string;
  challanNumber: string | null;
  challanDate: Date | null;
  invoiceNumber: string | null;
  invoiceDate: Date | null;
  dispatchedAt: Date | null;
  closedAt: Date | null;
  itcBookedAt: Date | null;
  valueSent: unknown;
  taxableValue: unknown;
  invoiceTotal: unknown;
  creditNoteTaxable: unknown;
  creditNoteTotal: unknown;
  creditNoteNumber: string | null;
  creditNoteDate: Date | null;
  valueDamaged: unknown;
  valueExcess: unknown;
  valueRounding: unknown;
  lines: Array<{
    gstRate: unknown;
    cgstAmount: unknown;
    sgstAmount: unknown;
    igstAmount: unknown;
    cnCgst: unknown;
    cnSgst: unknown;
    cnIgst: unknown;
  }>;
  /** In receipt order. */
  receipts: Array<{ id: string; receivedAt: Date; value: unknown }>;
  /** The projecting outlet's own rows for this transfer (out or in). */
  stockRows: Array<{ value: unknown }>;
}

const dateKey = (d: Date) => d.toISOString().slice(0, 10);

const HEADS = ['cgst', 'sgst', 'igst'] as const;

function headAmounts(
  l: TransferSnapshot['lines'][number],
  which: 'invoice' | 'credit' | 'itc',
): Array<{ name: (typeof HEADS)[number]; rate: number; amount: Dec }> {
  const rate = Number(dec(l.gstRate));
  const inv = [l.cgstAmount, l.sgstAmount, l.igstAmount].map((v) =>
    paisa(dec(v)),
  );
  const cn = [l.cnCgst, l.cnSgst, l.cnIgst].map((v) => paisa(dec(v)));
  return HEADS.map((name, i) => ({
    name,
    rate: componentRate(name, rate),
    amount:
      which === 'invoice'
        ? inv[i]
        : which === 'credit'
          ? cn[i]
          : inv[i].minus(cn[i]),
  })).filter((h) => !h.amount.isZero());
}

export function projectTransfer(
  t: TransferSnapshot | null,
  ctx: { businessId: string; currency: string; timeZone: string },
): DesiredEntry[] {
  if (!t || !t.dispatchedAt) return [];
  const side =
    ctx.businessId === t.businessId
      ? 'source'
      : ctx.businessId === t.toBusinessId
        ? 'destination'
        : null;
  if (!side) return [];
  const invoice = t.documentKind === 'invoice' && !!t.invoiceNumber;
  const label = (invoice ? t.invoiceNumber : t.challanNumber) ?? t.id;
  const day = (d: Date) => formatDateOnlyInTz(d, ctx.timeZone);
  const out: DesiredEntry[] = [];
  const push = (date: string, narration: string, signed: SignedLine[]) => {
    const lines = buildLines(signed);
    if (lines.length) {
      out.push({
        sourceType: invoice ? 'transfer_invoice' : 'transfer_challan',
        sourceId: t.id,
        currency: ctx.currency,
        documentDate: date,
        narration,
        lines,
      });
    }
  };
  const rows = rowsValue(t.stockRows);
  const inv = templateAccount('inventory');

  if (side === 'source') {
    const branch = interBranchAccount(t.toBusinessId, t.toName);
    const dispatchDate =
      invoice && t.invoiceDate
        ? dateKey(t.invoiceDate)
        : t.challanDate
          ? dateKey(t.challanDate)
          : day(t.dispatchedAt);
    if (!invoice) {
      const transit = templateAccount('stock_in_transit');
      push(dispatchDate, `Transfer ${label} sent`, [
        { account: transit, amount: rows.negated() },
        { account: inv, amount: rows },
      ]);
      let received = ZERO();
      for (const [i, r] of t.receipts.entries()) {
        const v = paisa(dec(r.value));
        received = received.plus(v);
        push(day(r.receivedAt), `Transfer ${label} received (${i + 1})`, [
          { account: branch, amount: v },
          { account: transit, amount: v.negated() },
        ]);
      }
      if (t.closedAt) {
        // Out rows are negative: what was sent is −rows.
        const left = rows.negated().minus(received);
        push(day(t.closedAt), `Transfer ${label} closed`, [
          { account: branch, amount: left },
          { account: transit, amount: left.negated() },
        ]);
      }
      return out;
    }
    const signed: SignedLine[] = [
      { account: branch, amount: paisa(dec(t.invoiceTotal)) },
      {
        account: templateAccount('sales.branch_transfer'),
        amount: paisa(dec(t.taxableValue)).negated(),
      },
      { account: templateAccount('cogs'), amount: rows.negated() },
      { account: inv, amount: rows },
    ];
    for (const l of t.lines) {
      for (const h of headAmounts(l, 'invoice')) {
        signed.push({
          account: outputTaxAccount(h.name, h.rate),
          amount: h.amount.negated(),
        });
      }
    }
    push(dispatchDate, `Branch transfer invoice ${label}`, signed);
    if (t.creditNoteNumber && t.creditNoteDate) {
      const cn: SignedLine[] = [
        {
          account: templateAccount('sales_returns.branch_transfer'),
          amount: paisa(dec(t.creditNoteTaxable)),
        },
        {
          account: branch,
          amount: paisa(dec(t.creditNoteTotal)).negated(),
        },
      ];
      for (const l of t.lines) {
        for (const h of headAmounts(l, 'credit')) {
          cn.push({
            account: outputTaxAccount(h.name, h.rate),
            amount: h.amount,
          });
        }
      }
      push(
        dateKey(t.creditNoteDate),
        `Branch transfer credit note ${t.creditNoteNumber}`,
        cn,
      );
    }
    return out;
  }

  // Destination.
  const branch = interBranchAccount(t.businessId, t.fromName);
  let inSoFar = ZERO();
  for (const [i, r] of t.receipts.entries()) {
    // The last receipt takes whatever of the in rows the earlier ones
    // didn't, so Stock in hand always equals the ledger exactly.
    const v =
      i === t.receipts.length - 1 ? rows.minus(inSoFar) : paisa(dec(r.value));
    inSoFar = inSoFar.plus(v);
    push(day(r.receivedAt), `Transfer ${label} received (${i + 1})`, [
      { account: inv, amount: v },
      { account: branch, amount: v.negated() },
    ]);
  }
  if (!t.closedAt) return out;
  const closeDate = day(t.closedAt);
  if (!invoice) {
    const loss = paisa(dec(t.valueSent)).minus(inSoFar);
    push(closeDate, `Transfer ${label} closed`, [
      { account: templateAccount('transit_loss'), amount: loss },
      { account: branch, amount: loss.negated() },
    ]);
    return out;
  }
  if (!t.itcBookedAt) return out;
  const owed = paisa(dec(t.invoiceTotal))
    .minus(paisa(dec(t.creditNoteTotal)))
    .minus(inSoFar);
  const loss = paisa(dec(t.valueDamaged))
    .minus(paisa(dec(t.valueExcess)))
    .plus(paisa(dec(t.valueRounding)));
  const signed: SignedLine[] = [
    { account: branch, amount: owed.negated() },
    { account: templateAccount('transit_loss'), amount: loss },
  ];
  let itc = ZERO();
  for (const l of t.lines) {
    for (const h of headAmounts(l, 'itc')) {
      itc = itc.plus(h.amount);
      signed.push({
        account: inputTaxAccount(h.name, h.rate),
        amount: h.amount,
      });
    }
  }
  signed.push({
    account: templateAccount('branch_transfer_margin'),
    amount: owed.minus(itc).minus(loss),
  });
  push(closeDate, `Branch transfer invoice ${label} closed`, signed);
  return out;
}
