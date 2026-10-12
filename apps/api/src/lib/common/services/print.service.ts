import { Injectable, Logger } from '@nestjs/common';
import ReceiptPrinterEncoder from '@point-of-sale/receipt-printer-encoder';

export interface KotData {
  kotNumber: string;
  tableName: string;
  orderType: string;
  captainName: string;
  items: Array<{
    name: string;
    quantity: number;
    modifiers?: string[];
    specialInstructions?: string;
  }>;
  notes?: string;
  businessName: string;
  timestamp: Date;
}

export interface ReceiptData {
  businessName: string;
  businessAddress?: string;
  businessPhone?: string;
  gstin?: string;
  receiptNumber: string;
  /** BE-ORD-11 daily call number (printed as "Order: 27"). */
  callNumber?: number;
  /** AG-03: "SWIGGY #4521" for an app order, under the bill number. */
  appOrder?: string;
  tableName?: string;
  captainName?: string;
  guestCount?: number;
  items: Array<{
    name: string;
    quantity: number;
    price: number;
    modifiers?: string;
  }>;
  subtotal: number;
  taxBreakdown?: Array<{ name: string; amount: number }>;
  /** AG-03: the s.9(5) line printed in place of GST on an app order. */
  taxNote?: string;
  discount?: { label: string; amount: number };
  total: number;
  paymentMethod: string;
  amountPaid: number;
  change?: number;
  timestamp: Date;
}

@Injectable()
export class PrintService {
  private readonly logger = new Logger(PrintService.name);

  /**
   * Generate ESC/POS encoded KOT for thermal printer.
   * Returns a Uint8Array that can be sent directly to a thermal printer.
   */
  generateKot(data: KotData): Uint8Array {
    const encoder = new ReceiptPrinterEncoder({
      language: 'esc-pos',
      width: 42,
    });

    let result = encoder
      .initialize()
      .align('center')
      .bold(true)
      .line(data.businessName)
      .bold(false)
      .line('─'.repeat(42))
      .align('left')
      .line(`KOT #${data.kotNumber}          ${data.orderType}`)
      .line(`Table: ${data.tableName}`)
      .line(`Captain: ${data.captainName}`)
      .line(
        `Time: ${data.timestamp.toLocaleTimeString()} ${data.timestamp.toLocaleDateString()}`,
      )
      .line('─'.repeat(42));

    for (const item of data.items) {
      result = result.line(`${item.quantity}x ${item.name}`);
      if (item.modifiers?.length) {
        for (const mod of item.modifiers) {
          result = result.line(`   - ${mod}`);
        }
      }
      if (item.specialInstructions) {
        result = result
          .bold(true)
          .line(`   >> ${item.specialInstructions}`)
          .bold(false);
      }
    }

    result = result.line('─'.repeat(42));

    if (data.notes) {
      result = result.bold(true).line(`Note: ${data.notes}`).bold(false);
    }

    result = result.line('─'.repeat(42)).newline().newline().cut();

    return result.encode();
  }

  /**
   * Generate ESC/POS encoded receipt for thermal printer.
   */
  generateReceipt(data: ReceiptData): Uint8Array {
    const encoder = new ReceiptPrinterEncoder({
      language: 'esc-pos',
      width: 42,
    });

    let result = encoder
      .initialize()
      .align('center')
      .bold(true)
      .line(data.businessName)
      .bold(false);

    if (data.businessAddress) result = result.line(data.businessAddress);
    if (data.businessPhone) result = result.line(`Ph: ${data.businessPhone}`);
    if (data.gstin) result = result.line(`GSTIN: ${data.gstin}`);

    result = result
      .line('═'.repeat(42))
      .align('left')
      .line(`Bill #: ${data.receiptNumber}`);

    // BE-ORD-11: the number the counter calls out.
    if (data.callNumber) result = result.line(`Order: ${data.callNumber}`);
    if (data.appOrder)
      result = result.bold(true).line(data.appOrder).bold(false);
    if (data.tableName) result = result.line(`Table: ${data.tableName}`);
    if (data.captainName) result = result.line(`Captain: ${data.captainName}`);
    if (data.guestCount) result = result.line(`Guests: ${data.guestCount}`);

    result = result
      .line(
        `Date: ${data.timestamp.toLocaleDateString()} ${data.timestamp.toLocaleTimeString()}`,
      )
      .line('─'.repeat(42));

    // Items
    for (const item of data.items) {
      const itemTotal = (item.quantity * item.price).toFixed(2);
      const nameLine = `${item.quantity}x ${item.name}`;
      const padding = 42 - nameLine.length - itemTotal.length;
      result = result.line(
        `${nameLine}${' '.repeat(Math.max(1, padding))}${itemTotal}`,
      );
      if (item.modifiers) {
        result = result.line(`   ${item.modifiers}`);
      }
    }

    result = result.line('─'.repeat(42));

    // Totals
    const pad = (label: string, value: string) => {
      const space = 42 - label.length - value.length;
      return `${label}${' '.repeat(Math.max(1, space))}${value}`;
    };

    result = result.line(pad('Subtotal', data.subtotal.toFixed(2)));

    if (data.taxBreakdown) {
      for (const tax of data.taxBreakdown) {
        result = result.line(pad(tax.name, tax.amount.toFixed(2)));
      }
    }
    if (data.taxNote) result = result.line(data.taxNote);

    if (data.discount) {
      result = result.line(
        pad(data.discount.label, `-${data.discount.amount.toFixed(2)}`),
      );
    }

    result = result
      .line('─'.repeat(42))
      .bold(true)
      .line(pad('TOTAL', data.total.toFixed(2)))
      .bold(false)
      .line(pad(`Paid (${data.paymentMethod})`, data.amountPaid.toFixed(2)));

    if (data.change && data.change > 0) {
      result = result.line(pad('Change', data.change.toFixed(2)));
    }

    result = result
      .line('─'.repeat(42))
      .align('center')
      .line('Thank you! Visit again.')
      .line('═'.repeat(42))
      .newline()
      .newline()
      .cut();

    return result.encode();
  }
}
