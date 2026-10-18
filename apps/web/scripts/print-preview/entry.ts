/**
 * Browser half of `scripts/print-preview.mjs` (i18n PR 3): builds sample KOTs
 * and bills in en/hi/mr with the real layouts and catalogue words, encodes
 * them exactly as the till does (hybrid or full raster, on a real canvas with
 * the bundled Noto Sans Devanagari), then *prints* the bytes on an ESC/POS
 * emulator canvas so the PNG shows what the paper would: text in a 12 × 24
 * dot font A, raster bands as their dots.
 */
import type { LunaLocale } from '@ocopus/i18n';
import {
  encodeHybrid,
  encodeRaster,
  kotDocument,
  receiptDocument,
  type CreateCanvas,
  type KotData,
  type ReceiptData,
} from '../../../../packages/print/src/index';
import {
  kotLabels,
  localThanks,
  printedOrderType,
  withoutLabel,
} from '../../../../packages/client-core/src/print/labels';

const createCanvas: CreateCanvas = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c as unknown as ReturnType<CreateCanvas>;
};

const MENU: Record<string, { hi: string; mr: string }> = {
  'Paneer Tikka': { hi: 'पनीर टिक्का', mr: 'पनीर टिक्का' },
  'Misal Pav': { hi: 'मिसल पाव', mr: 'मिसळ पाव' },
  'Kothimbir Vadi': { hi: 'कोथिंबीर वड़ी', mr: 'कोथिंबीर वडी' },
  Shrikhand: { hi: 'श्रीखंड', mr: 'श्रीखंड' },
  'Special Thali': { hi: 'स्पेशल थाली', mr: 'स्पेशल थाळी' },
  'Masala Chhaas': { hi: 'मसाला छाछ', mr: 'मसाला ताक' },
  'Butter Naan': { hi: 'बटर नान', mr: 'बटर नान' },
};
const name = (n: string, locale: LunaLocale) => (locale === 'en' ? n : MENU[n]![locale]);

const stamp: Record<LunaLocale, string> = {
  en: '18 Oct 2026, 13:05',
  hi: '18 अक्टू॰ 2026, 13:05',
  mr: '18 ऑक्टो, 2026, 13:05',
};

function kot(locale: LunaLocale): KotData {
  return {
    stationNames: ['Kitchen'],
    callNumber: '27',
    orderNumber: 'ORD-20261018-0027',
    orderType: printedOrderType('dine_in', locale)!,
    tableName: 'T4',
    tableQrPin: '4821',
    staffName: 'Asha',
    timestamp: '2026-10-18T07:35:00Z',
    items: [
      {
        quantity: 2,
        name: name('Paneer Tikka', locale),
        details: ['Large', withoutLabel('onion', locale)],
        note: 'extra spicy',
      },
      { quantity: 1, name: name('Misal Pav', locale), details: [withoutLabel('farsan', locale)] },
      { quantity: 3, name: name('Kothimbir Vadi', locale) },
      { quantity: 1, name: name('Shrikhand', locale) },
      { quantity: 1, name: name('Special Thali', locale), details: ['Extra roti'] },
      { quantity: 2, name: name('Masala Chhaas', locale) },
      { quantity: 4, name: name('Butter Naan', locale) },
    ],
    notes:
      locale === 'en' ? 'Birthday table' : locale === 'hi' ? 'जन्मदिन की टेबल' : 'वाढदिवसाचं टेबल',
  };
}

function bill(locale: LunaLocale): ReceiptData {
  const items = [
    ['Paneer Tikka', 2, 280, 'Large, No onion'],
    ['Misal Pav', 1, 120, undefined],
    ['Shrikhand', 1, 90, undefined],
    ['Masala Chhaas', 2, 60, undefined],
  ] as const;
  const local = locale === 'en' ? null : locale;
  return {
    businessName: 'Kolhapuri Katta',
    businessAddress: '14 FC Road, Pune 411004',
    businessPhone: '020 2553 1100',
    gstin: '27ABCDE1234F1Z5',
    receiptNumber: 'INV2627/000427',
    invoiceDates: { invoiceDate: '18/10/2026' },
    callNumber: 27,
    tableName: 'T4',
    captainName: 'Asha',
    items: items.map(([n, quantity, price, modifiers]) => ({
      name: n,
      quantity,
      price,
      lineTotal: quantity * price,
      ...(modifiers && { modifiers }),
      ...(local && { localName: name(n, local) }),
    })),
    subtotal: 790,
    taxBreakdown: [
      { name: 'CGST 2.5%', amount: 19.75 },
      { name: 'SGST 2.5%', amount: 19.75 },
    ],
    total: 829.5,
    paymentMethod: 'upi',
    amountPaid: 829.5,
    timestamp: '2026-10-18T07:35:00Z',
    ...(local && { localThanks: localThanks(local)! }),
  };
}

// ── A small ESC/POS printer emulator ─────────────────────────────────────
const CP437: Record<number, string> = { 0xc4: '─', 0xcd: '═', 0xb3: '│' };

function emulate(bytes: Uint8Array, dots: number): HTMLCanvasElement {
  const ops: ((ctx: CanvasRenderingContext2D, y: number) => number)[] = [];
  let bold = false;
  let size = 1;
  let line: { ch: string; bold: boolean; size: number }[] = [];
  const flushLine = () => {
    const chars = line;
    line = [];
    const h = Math.max(1, ...chars.map((c) => c.size)) * 24 + 6;
    ops.push((ctx, y) => {
      let x = 0;
      for (const c of chars) {
        ctx.font = `${c.bold ? 'bold ' : ''}${20 * c.size}px "Courier New", monospace`;
        ctx.fillText(c.ch, x, y + 2);
        x += 12 * c.size;
      }
      return h;
    });
  };
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i]!;
    if (b === 0x1b) {
      const c = bytes[i + 1];
      if (c === 0x40) i += 2;
      else if (c === 0x45) {
        bold = bytes[i + 2] === 1;
        i += 3;
      } else if (c === 0x4d || c === 0x74 || c === 0x61 || c === 0x21 || c === 0x2d) i += 3;
      else i += 2;
    } else if (b === 0x1c) i += 2;
    else if (b === 0x1d) {
      const c = bytes[i + 1];
      if (c === 0x21) {
        size = (bytes[i + 2]! & 0x0f) + 1;
        i += 3;
      } else if (c === 0x56) {
        ops.push((ctx, y) => {
          ctx.setLineDash([6, 6]);
          ctx.beginPath();
          ctx.moveTo(0, y + 8);
          ctx.lineTo(dots, y + 8);
          ctx.stroke();
          return 16;
        });
        i += 3;
      } else if (c === 0x76) {
        const xb = bytes[i + 4]! | (bytes[i + 5]! << 8);
        const rows = bytes[i + 6]! | (bytes[i + 7]! << 8);
        const data = bytes.slice(i + 8, i + 8 + xb * rows);
        ops.push((ctx, y) => {
          const img = ctx.createImageData(xb * 8, rows);
          for (let r = 0; r < rows; r++)
            for (let x = 0; x < xb * 8; x++) {
              const on = (data[r * xb + (x >> 3)]! >> (7 - (x & 7))) & 1;
              const k = (r * xb * 8 + x) * 4;
              img.data[k] = img.data[k + 1] = img.data[k + 2] = on ? 0 : 255;
              img.data[k + 3] = 255;
            }
          ctx.putImageData(img, 0, y);
          return rows;
        });
        i += 8 + xb * rows;
      } else i += 3;
    } else if (b === 0x0a) {
      flushLine();
      i += 1;
    } else if (b === 0x0d) i += 1;
    else {
      line.push({ ch: CP437[b] ?? String.fromCharCode(b), bold, size });
      i += 1;
    }
  }
  if (line.length) flushLine();
  const probe = document.createElement('canvas').getContext('2d')!;
  let height = 16;
  for (const op of ops) height += op(probe, 0);
  const out = document.createElement('canvas');
  out.width = dots + 32;
  out.height = height;
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.translate(16, 8);
  ctx.fillStyle = '#000';
  ctx.strokeStyle = '#999';
  ctx.textBaseline = 'top';
  let y = 0;
  for (const op of ops) y += op(ctx, y);
  return out;
}

export interface Preview {
  readonly file: string;
  readonly png: string;
  readonly bytes: number;
}

(window as unknown as { renderPreviews: () => Promise<Preview[]> }).renderPreviews = async () => {
  await document.fonts.load('22px "Noto Sans Devanagari Variable"', 'क्ष');
  await document.fonts.load('bold 22px "Noto Sans Devanagari Variable"', 'क्ष');
  const out: Preview[] = [];
  const add = (file: string, bytes: Uint8Array, paperWidth: 58 | 80) => {
    const canvas = emulate(bytes, paperWidth === 80 ? 576 : 384);
    out.push({ file, png: canvas.toDataURL('image/png'), bytes: bytes.length });
  };
  for (const locale of ['en', 'hi', 'mr'] as const)
    for (const paperWidth of [58, 80] as const) {
      const fmt = () => stamp[locale];
      const k = kotDocument(kot(locale), {
        paperWidth,
        formatTimestamp: fmt,
        labels: kotLabels(locale),
      });
      add(
        `kot-${locale}-${paperWidth}mm.png`,
        encodeHybrid(k, createCanvas, { paperWidth }),
        paperWidth,
      );
      if (locale !== 'en')
        add(
          `kot-${locale}-${paperWidth}mm-full-raster.png`,
          encodeRaster(k, createCanvas, { paperWidth }),
          paperWidth,
        );
      const r = receiptDocument(bill(locale), { paperWidth, formatTimestamp: () => stamp.en });
      add(
        `bill-${locale}-${paperWidth}mm.png`,
        encodeHybrid(r, createCanvas, { paperWidth }),
        paperWidth,
      );
    }
  return out;
};
