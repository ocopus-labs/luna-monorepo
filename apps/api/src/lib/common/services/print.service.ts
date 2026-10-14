import { Injectable } from '@nestjs/common';
import { encodeKot, encodeReceipt, type ReceiptData } from '@ocopus/print';

export type { ReceiptData } from '@ocopus/print';

/** The KOT shape this service has always taken (callers outside the order flow). */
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

/**
 * ESC/POS for thermal printers. The layout itself lives in `@ocopus/print`
 * (TAURI-05), shared with the web app and the native shells, so a receipt
 * printed from the till over Bluetooth and the `GET …/thermal-receipt` bytes
 * come from the same code. This service only adapts the API's shapes.
 */
@Injectable()
export class PrintService {
  /** ESC/POS KOT bytes for an 80 mm printer. */
  generateKot(data: KotData): Uint8Array {
    return encodeKot({
      businessName: data.businessName,
      callNumber: data.kotNumber,
      orderType: data.orderType,
      tableName: data.tableName,
      staffName: data.captainName,
      timestamp: data.timestamp,
      items: data.items.map((item) => ({
        quantity: item.quantity,
        name: item.name,
        details: item.modifiers ?? [],
        note: item.specialInstructions ?? null,
      })),
      notes: data.notes ?? null,
    });
  }

  /**
   * ESC/POS receipt bytes for an 80 mm printer, byte-identical to what this
   * service printed before the layout moved (`@ocopus/print`'s golden test).
   */
  generateReceipt(data: ReceiptData): Uint8Array {
    return encodeReceipt(data);
  }
}
