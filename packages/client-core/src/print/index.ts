export {
  PRINTER_TRANSPORTS,
  PrinterError,
  createPrinterBridge,
  describeTarget,
  parseLanAddress,
  parseTarget,
  targetKey,
  type ConfiguredPrinter,
  type DiscoveredPrinter,
  type NativePrintTransport,
  type PrintMode,
  type PrintResult,
  type PrinterBridge,
  type PrinterStatus,
  type PrinterTarget,
  type PrinterTransport,
  type TransportAvailability,
} from './bridge';
export {
  EMPTY_PRINTER_CONFIG,
  findSamePrinter,
  hasNativePrinter,
  parsePrinterConfig,
  readPrinterConfig,
  removePrinter,
  upsertPrinter,
  writePrinterConfig,
  type DevicePrinterConfig,
} from './config';
export { routeKot, type KotLine, type KotRouting, type KotTicketRoute } from './routing';
export {
  kotDataFromPosKot,
  receiptDataFromPosReceipt,
  type KotDocumentOptions,
  type ReceiptDocumentOptions,
} from './documents';
export {
  kotLabels,
  kotPrintedName,
  localThanks,
  printedOrderType,
  translatedName,
  withoutLabel,
} from './labels';
export {
  createTillPrinter,
  type KotPrintOutcome,
  type TillPrinter,
  type TillPrinterOptions,
} from './printing';
export { tauriPrintTransport, type TauriInvoke } from './tauri';
// The layout itself (TAURI-05): shared with the API's PrintService.
export {
  CODEPAGE_MAPPINGS,
  PAPER_COLUMNS,
  PAPER_WIDTHS,
  bytesToBase64,
  drawerKick,
  KOT_LABELS_EN,
  encodeHybrid,
  encodeKot,
  encodeReceipt,
  isPaperWidth,
  type CodepageMapping,
  type CreateCanvas,
  type PaperWidth,
} from '@ocopus/print';

/** OFF-05a: a tax invoice's invoice date and date of supply (business zone). */
export { receiptInvoiceDates } from '@ocopus/print';

/** RX-19: Code 128 B bars, for the browser receipt's invoice barcode. */
export { code128Widths, isCode128B } from '@ocopus/print';
