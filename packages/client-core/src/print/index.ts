export {
  PRINTER_TRANSPORTS,
  PrinterError,
  createPrinterBridge,
  describeTarget,
  isLabelPrinter,
  parseLanAddress,
  parseTarget,
  targetKey,
  type ConfiguredPrinter,
  type DiscoveredPrinter,
  type LabelPrinterSetup,
  type PrinterProtocol,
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
export {
  hasMrp,
  priceTagContent,
  priceTagRowForVariant,
  priceTagRows,
  priceTagRowsForLines,
  tagAmount,
  type PriceTagBusiness,
  type PriceTagOptions,
  type PriceTagResolution,
  type PriceTagRow,
  type PriceTagSourceLine,
} from './price-tags';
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
export {
  percent,
  receiptCustomerLine,
  receiptDueDate,
  receiptFssaiLine,
  receiptInvoiceDates,
} from '@ocopus/print';

/** RX-19: Code 128 B bars, for the browser receipt's invoice barcode. */
export { code128Widths, isCode128B } from '@ocopus/print';

/** RX-14: label presets and the A4 sticker sheet, for the web's tag dialog. */
export {
  LABEL_DPIS,
  LABEL_LANGUAGES,
  LABEL_MAX_COPIES,
  LABEL_PRESETS,
  LABEL_PRESET_IDS,
  SHEET_LAYOUTS,
  SHEET_LAYOUT_IDS,
  isSheetLayoutId,
  labelPreviewSvg,
  labelSheetSvg,
  layoutLabel,
  sheetCapacity,
  type LabelContent,
  type LabelField,
  type LabelDpi,
  type LabelLanguage,
  type LabelPresetId,
  type SheetLayoutId,
} from '@ocopus/print';
/** RX-49: the alteration slip's data (laid out by `@ocopus/print`). */
export type { AlterationSlipData } from '@ocopus/print';
