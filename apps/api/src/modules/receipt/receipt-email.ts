import type { InvoicePdfData } from 'src/lib/common/services/pdf.service';

/**
 * CQ-16: the receipt email's HTML body, from the same invoice data as the
 * PDF: the document title, the seller's GSTIN and (food) FSSAI number, the
 * customer (name, last four phone digits) and salesperson, HSN/SAC and GST
 * rate per line (CGST Rule 46), charges, each head, the taxable value and
 * heads per rate, every tender and (retail) what the MRPs saved. Every
 * value is HTML-escaped: names come from the catalogue and the till.
 */

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Text safe inside HTML. */
export function esc(value: string | number | null | undefined): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

const CELL = 'padding:6px 12px;border-bottom:1px solid #eee;';
const SUM = 'padding:4px 12px;text-align:right;';

const money = (n: number) => n.toFixed(2);

/** One right-aligned totals row across the item table. */
function sumRow(label: string, amount: string, span: number): string {
  return `<tr><td colspan="${span}" style="${SUM}">${esc(label)}</td><td style="${SUM}">${esc(amount)}</td></tr>`;
}

/** The line's GST rate, with the slab note (CQ-6A), or ''. */
export function lineRateText(item: InvoicePdfData['items'][number]): string {
  if (item.taxRate === undefined) return '';
  const rate = `${Number(item.taxRate.toFixed(3))}%`;
  return item.taxRateNote ? `${rate} (${item.taxRateNote})` : rate;
}

function itemRow(
  item: InvoicePdfData['items'][number],
  taxCols: boolean,
): string {
  const mrp =
    item.mrp && item.mrp * item.quantity > item.amount
      ? `<br/><span style="color:#666;font-size:12px;">MRP ${esc(money(item.mrp))}</span>`
      : '';
  const tax = taxCols
    ? `<td style="${CELL}">${esc(item.hsnCode ?? '')}</td><td style="${CELL}text-align:right;">${esc(lineRateText(item))}</td>`
    : '';
  return `<tr>
            <td style="${CELL}">${esc(item.name)}${mrp}</td>${tax}
            <td style="${CELL}text-align:right;">${item.quantity}</td>
            <td style="${CELL}text-align:right;">${esc(money(item.rate))}</td>
            <td style="${CELL}text-align:right;">${esc(money(item.amount))}</td>
          </tr>`;
}

function totalsRows(data: InvoicePdfData, span: number): string {
  const rows = [sumRow('Subtotal', money(data.subtotal), span)];
  for (const c of data.charges ?? [])
    rows.push(sumRow(c.label, money(c.amount), span));
  if (data.discount)
    rows.push(sumRow('Discount', `-${money(data.discount)}`, span));
  for (const t of data.taxBreakdown ?? []) {
    const label = t.rate ? `${t.name} (${t.rate})` : t.name;
    rows.push(sumRow(label, money(t.amount), span));
  }
  rows.push(
    `<tr style="font-weight:bold;font-size:1.1em;"><td colspan="${span}" style="padding:8px 12px;text-align:right;">Total</td><td style="padding:8px 12px;text-align:right;">${esc(money(data.total))}</td></tr>`,
  );
  if (data.youSaved) rows.push(sumRow('You saved', money(data.youSaved), span));
  return rows.join('');
}

/** CGST Rule 46: the taxable value and each head at each GST rate. */
function gstSummaryHtml(data: InvoicePdfData): string {
  if (!data.gstSummary?.length || data.taxNote) return '';
  const rows = data.gstSummary
    .map(
      (g) =>
        `<tr><td style="padding:2px 12px;">Taxable @ ${esc(g.rate)}</td><td style="${SUM}">${esc(money(g.taxableValue))}</td></tr>` +
        g.components
          .map(
            (c) =>
              `<tr><td style="padding:2px 12px 2px 24px;">${esc(c.name)}</td><td style="${SUM}">${esc(money(c.amount))}</td></tr>`,
          )
          .join(''),
    )
    .join('');
  const title = data.taxInclusive ? 'Prices include GST' : 'GST summary';
  return `<table style="width:100%;border-collapse:collapse;margin:8px 0;font-size:13px;color:#444;"><tr><td colspan="2" style="padding:2px 12px;font-weight:bold;">${title}</td></tr>${rows}</table>`;
}

function paymentsHtml(data: InvoicePdfData): string {
  if (data.tenders?.length) {
    return data.tenders
      .map(
        (t) =>
          `<p>Paid by <strong>${esc(t.label)}</strong>: ${esc(money(t.amount))}</p>`,
      )
      .join('');
  }
  return `<p>Paid via <strong>${esc(data.paymentMethod)}</strong>: ${esc(money(data.amountPaid))}</p>`;
}

function headerHtml(data: InvoicePdfData): string {
  const muted = (text: string) =>
    `<p style="text-align:center;color:#666;margin:2px 0;">${text}</p>`;
  return [
    `<h2 style="text-align:center;">${esc(data.businessName)}</h2>`,
    data.businessAddress ? muted(esc(data.businessAddress)) : '',
    data.gstin ? muted(`GSTIN: ${esc(data.gstin)}`) : '',
    data.fssai ? muted(`FSSAI Lic. No. ${esc(data.fssai)}`) : '',
    data.documentTitle
      ? `<p style="text-align:center;font-weight:bold;letter-spacing:1px;">${esc(data.documentTitle)}</p>`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function partiesHtml(data: InvoicePdfData): string {
  const customer = [
    data.customerName,
    data.customerPhone ? `Ph ${data.customerPhone}` : null,
  ]
    .filter(Boolean)
    .join(', ');
  return [
    customer ? `<p><strong>Customer:</strong> ${esc(customer)}</p>` : '',
    data.salesperson
      ? `<p><strong>Salesperson:</strong> ${esc(data.salesperson)}</p>`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function receiptEmailHtml(
  data: InvoicePdfData,
  loyaltyLine = '',
): string {
  const taxCols = data.items.some((i) => i.hsnCode || i.taxRate !== undefined);
  const span = taxCols ? 5 : 3;
  const taxHeads = taxCols
    ? '<th style="padding:8px 12px;text-align:left;">HSN/SAC</th><th style="padding:8px 12px;text-align:right;">GST</th>'
    : '';
  return `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;">
        ${headerHtml(data)}
        <hr/>
        <p><strong>${data.documentTitle ? 'Invoice' : 'Bill'}:</strong> ${esc(data.invoiceNumber)} &nbsp; <strong>Date:</strong> ${esc(data.date.toLocaleDateString('en-IN'))}</p>
        ${partiesHtml(data)}
        <table style="width:100%;border-collapse:collapse;margin:16px 0;">
          <thead>
            <tr style="background:#f5f5f5;">
              <th style="padding:8px 12px;text-align:left;">Item</th>${taxHeads}
              <th style="padding:8px 12px;text-align:right;">Qty</th>
              <th style="padding:8px 12px;text-align:right;">Rate</th>
              <th style="padding:8px 12px;text-align:right;">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${data.items.map((i) => itemRow(i, taxCols)).join('')}
          </tbody>
          <tfoot>
            ${totalsRows(data, span)}
          </tfoot>
        </table>
        ${data.taxNote ? `<p style="color:#666;">${esc(data.taxNote)}</p>` : ''}
        ${gstSummaryHtml(data)}
        ${paymentsHtml(data)}
        ${loyaltyLine}
        <hr/>
        <p style="text-align:center;color:#999;font-size:12px;">Thank you for your purchase!</p>
      </div>
    `;
}
