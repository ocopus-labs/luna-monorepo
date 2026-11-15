/**
 * RX-16: bulk spreadsheet import (retail-erp-plan §6 lane C). The shared
 * vocabulary of the API (`apps/api/src/modules/bulk-import`) and the web
 * stepper: what can be imported, the fields of each kind, the limits, and
 * the header aliases the column guesser reads.
 *
 * Header aliases are compared after `importHeaderKey` (lower case, letters
 * and digits only), so "Item Name", "ITEM_NAME" and "item name:" are one key.
 *
 * The **Vasy** aliases are provisional: they are the headers Vasy ERP and
 * similar Indian retail ERPs commonly print in their item, stock, party and
 * outstanding exports, gathered without a real export from the chain. The
 * guesser is tolerant (any alias of any preset matches), so a header we
 * didn't foresee is mapped by hand once and saved as a template.
 */

export const IMPORT_ENTITIES = [
  "items",
  "stock",
  "suppliers",
  "customers",
] as const;
export type ImportEntity = (typeof IMPORT_ENTITIES)[number];

export const IMPORT_PRESETS = ["luna", "vasy"] as const;
export type ImportPreset = (typeof IMPORT_PRESETS)[number];

/** How a cell is read. */
export type ImportFieldKind =
  | "text"
  | "code"
  | "money"
  /** A unit cost: kept to 6 decimals, as the stock ledger costs. */
  | "cost"
  | "quantity"
  | "percent"
  | "integer"
  | "date"
  | "phone"
  | "email"
  /** One or more http(s) URLs, separated by `|` or `,`. */
  | "urls";

export interface ImportFieldDef {
  key: string;
  kind: ImportFieldKind;
  /** The column must be mapped. */
  required?: boolean;
  /** The Luna template's header. */
  header: string;
  /** Extra normalised headers (`importHeaderKey`) of the Luna template. */
  luna?: readonly string[];
  /** Provisional Vasy ERP export headers (normalised). */
  vasy?: readonly string[];
}

/** Server-side limits (the web shows them before upload). */
export const IMPORT_LIMITS = {
  /** Upload size: a 25k-row sheet is ~2–4 MB as XLSX, ~3 MB as CSV. */
  maxBytes: 10 * 1024 * 1024,
  /** Data rows per file (after blank rows are dropped). */
  maxRows: 25_000,
  /** Rows one apply call writes. */
  batchRows: 500,
  /** Rows the guesser looks through for the header row. */
  headerScanRows: 20,
  /** Error rows a dry run returns with their cells (for the CSV). */
  maxErrorRows: 5_000,
  /** Rows a dry run lists (the review table). */
  maxPreviewRows: 300,
  /** Saved mapping templates per business and kind. */
  maxTemplates: 20,
  /** Image URLs one item takes from a file (tried in order). */
  maxImageUrls: 10,
  /** Characters of one image URL. */
  maxUrlLength: 2048,
} as const;

const f = (
  key: string,
  kind: ImportFieldKind,
  header: string,
  opts: { required?: boolean; luna?: string[]; vasy?: string[] } = {},
): ImportFieldDef => ({ key, kind, header, ...opts });

/** The fields of each kind, in template order. */
export const IMPORT_FIELDS: Record<ImportEntity, readonly ImportFieldDef[]> = {
  items: [
    f("styleCode", "code", "Style code", {
      luna: ["style", "stylecode", "styleno"],
      vasy: [
        "designno",
        "design",
        "designcode",
        "articleno",
        "article",
        "styleno",
        "modelno",
      ],
    }),
    f("name", "text", "Name", {
      required: true,
      luna: ["name", "itemname", "productname", "product"],
      vasy: [
        "itemname",
        "productname",
        "itemdescription",
        "description1",
        "item",
      ],
    }),
    f("category", "text", "Category", {
      luna: ["category"],
      vasy: [
        "category",
        "group",
        "itemgroup",
        "productgroup",
        "department",
        "subgroup",
      ],
    }),
    f("size", "text", "Size", { luna: ["size"], vasy: ["size", "sizename"] }),
    f("colour", "text", "Colour", {
      luna: ["colour", "color"],
      vasy: ["colour", "color", "shade", "colorname", "colourname"],
    }),
    f("sku", "code", "SKU", {
      luna: ["sku", "skucode"],
      vasy: ["itemcode", "productcode", "sku", "code"],
    }),
    f("barcode", "code", "Barcode", {
      luna: ["barcode", "ean", "gtin", "ean13"],
      vasy: ["barcode", "barcodeno", "eancode", "ean"],
    }),
    f("price", "money", "Selling price", {
      required: true,
      luna: ["price", "sellingprice", "saleprice"],
      vasy: [
        "salerate",
        "salesrate",
        "sellingprice",
        "rate",
        "saleprice",
        "rsp",
      ],
    }),
    f("mrp", "money", "MRP", { luna: ["mrp"], vasy: ["mrp", "mrprate"] }),
    f("hsn", "code", "HSN", {
      luna: ["hsn", "hsncode", "hsnsac"],
      vasy: ["hsn", "hsncode", "hsnsac", "hsnno"],
    }),
    f("gstRate", "percent", "GST %", {
      luna: ["gst", "gstrate", "gstpercent", "taxrate"],
      vasy: ["gst", "gstper", "gstrate", "tax", "taxper", "taxrate", "igst"],
    }),
    f("description", "text", "Description", {
      luna: ["description"],
      vasy: ["remarks", "description2"],
    }),
    f("imageUrl", "urls", "Image URL", {
      luna: [
        "imageurl",
        "image",
        "imageurls",
        "photo",
        "photourl",
        "imagelink",
      ],
      vasy: [
        "imageurl",
        "image",
        "imagepath",
        "productimage",
        "imagelink",
        "photo",
        "photourl",
      ],
    }),
  ],
  stock: [
    f("sku", "code", "SKU", {
      luna: ["sku", "skucode"],
      vasy: ["itemcode", "productcode", "sku", "code"],
    }),
    f("barcode", "code", "Barcode", {
      luna: ["barcode", "ean"],
      vasy: ["barcode", "barcodeno", "eancode"],
    }),
    f("quantity", "quantity", "Quantity", {
      required: true,
      luna: ["quantity", "qty", "openingqty", "onhand"],
      vasy: [
        "closingstock",
        "closingqty",
        "stockqty",
        "qty",
        "quantity",
        "balanceqty",
        "clqty",
      ],
    }),
    f("unitCost", "cost", "Unit cost", {
      luna: ["unitcost", "cost", "costprice"],
      vasy: [
        "purchaserate",
        "purrate",
        "costrate",
        "cost",
        "landingcost",
        "prate",
      ],
    }),
    f("value", "money", "Value", {
      luna: ["value", "stockvalue", "totalcost"],
      vasy: ["closingvalue", "stockvalue", "value", "amount"],
    }),
    f("outlet", "text", "Outlet", {
      luna: ["outlet", "store", "branch"],
      vasy: ["branch", "location", "store", "branchname", "godown"],
    }),
  ],
  suppliers: [
    f("name", "text", "Name", {
      required: true,
      luna: ["name", "suppliername", "vendorname", "supplier"],
      vasy: ["partyname", "ledgername", "suppliername", "accountname", "party"],
    }),
    f("code", "code", "Supplier code", {
      luna: ["code", "suppliercode"],
      vasy: ["partycode", "ledgercode", "accountcode", "code"],
    }),
    f("contactPerson", "text", "Contact person", {
      luna: ["contactperson", "contact"],
      vasy: ["contactperson", "contactname"],
    }),
    f("phone", "phone", "Phone", {
      luna: ["phone", "mobile"],
      vasy: ["mobile", "mobileno", "phone", "phoneno", "contactno"],
    }),
    f("email", "email", "Email", {
      luna: ["email"],
      vasy: ["email", "emailid"],
    }),
    f("gstin", "code", "GSTIN", {
      luna: ["gstin", "gstno", "taxid"],
      vasy: ["gstin", "gstno", "gstnumber", "gstinno"],
    }),
    f("address", "text", "Address", {
      luna: ["address"],
      vasy: ["address", "address1"],
    }),
    f("city", "text", "City", { luna: ["city"], vasy: ["city", "town"] }),
    f("pincode", "code", "PIN code", {
      luna: ["pincode", "pin"],
      vasy: ["pincode", "pin", "zipcode"],
    }),
    f("creditDays", "integer", "Credit days", {
      luna: ["creditdays"],
      vasy: ["creditdays", "creditperiod", "duedays"],
    }),
    f("openingBalance", "money", "Opening balance (we owe)", {
      luna: ["openingbalance", "openingbalanceweowe", "payable", "balance"],
      vasy: [
        "closingbalance",
        "balance",
        "outstanding",
        "openingbalance",
        "balanceamount",
      ],
    }),
    f("balanceSide", "text", "Dr/Cr", {
      luna: ["drcr"],
      vasy: ["drcr", "type", "balancetype"],
    }),
  ],
  customers: [
    f("name", "text", "Name", {
      required: true,
      luna: ["name", "customername", "customer"],
      vasy: ["partyname", "customername", "ledgername", "accountname", "party"],
    }),
    f("phone", "phone", "Phone", {
      required: true,
      luna: ["phone", "mobile"],
      vasy: ["mobile", "mobileno", "phone", "phoneno", "contactno"],
    }),
    f("email", "email", "Email", {
      luna: ["email"],
      vasy: ["email", "emailid"],
    }),
    f("gstin", "code", "GSTIN", {
      luna: ["gstin", "gstno", "taxid"],
      vasy: ["gstin", "gstno", "gstnumber"],
    }),
    f("city", "text", "City", { luna: ["city"], vasy: ["city", "town"] }),
    f("pincode", "code", "PIN code", {
      luna: ["pincode", "pin"],
      vasy: ["pincode", "pin"],
    }),
    f("openingBalance", "money", "Opening balance (owes us)", {
      luna: [
        "openingbalance",
        "openingbalanceowesus",
        "receivable",
        "balance",
        "due",
      ],
      vasy: [
        "closingbalance",
        "balance",
        "outstanding",
        "openingbalance",
        "dueamount",
      ],
    }),
    f("balanceSide", "text", "Dr/Cr", {
      luna: ["drcr"],
      vasy: ["drcr", "type", "balancetype"],
    }),
  ],
};

/** One example row of the Luna template, by field key (literal data, never translated). */
export const IMPORT_TEMPLATE_EXAMPLE: Record<
  ImportEntity,
  Record<string, string>
> = {
  items: {
    styleCode: "DJ-24",
    name: "Denim jacket",
    category: "Jackets",
    size: "M",
    colour: "Indigo",
    sku: "DJ24-M-IND",
    barcode: "8901234567890",
    price: "2,499.00",
    mrp: "2,999.00",
    hsn: "620130",
    // CQ-18: 5%, the apparel slab rate at or below Rs 2,500 a piece (GST 2.0).
    gstRate: "5",
    description: "",
    imageUrl: "https://example.com/photos/dj24-indigo.jpg",
  },
  stock: {
    sku: "DJ24-M-IND",
    barcode: "",
    quantity: "12",
    unitCost: "1,150.00",
    value: "",
    outlet: "",
  },
  suppliers: {
    name: "Shree Textiles",
    code: "SHREE",
    contactPerson: "Mahesh",
    phone: "9820012345",
    email: "",
    gstin: "27AAACS1234A1Z2",
    address: "12 Kalbadevi Road",
    city: "Mumbai",
    pincode: "400002",
    creditDays: "30",
    openingBalance: "1,25,000.00",
    balanceSide: "Cr",
  },
  customers: {
    name: "Asha Patil",
    phone: "9876543210",
    email: "",
    gstin: "",
    city: "Pune",
    pincode: "411001",
    openingBalance: "4,500.00",
    balanceSide: "Dr",
  },
};

/** A header cell as the guesser compares it. */
export function importHeaderKey(header: unknown): string {
  return String(header ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** Column index per field key; a field that is not mapped is absent. */
export type ImportMapping = Record<string, number>;

/** The first free column whose header key is one of `aliases`, or -1. */
function freeColumn(
  keys: readonly string[],
  aliases: readonly string[],
  used: ReadonlySet<number>,
): number {
  for (const alias of aliases) {
    const at = keys.findIndex(
      (k, i) => k !== "" && k === alias && !used.has(i),
    );
    if (at >= 0) return at;
  }
  return -1;
}

/** The preset's own aliases (and the template header) first. */
const presetAliases = (preset: ImportPreset) => (d: ImportFieldDef) => [
  importHeaderKey(d.header),
  ...((preset === "vasy" ? d.vasy : d.luna) ?? []),
];

/** Then any alias of either preset. */
const anyAliases = (d: ImportFieldDef) => [
  ...(d.luna ?? []),
  ...(d.vasy ?? []),
];

/**
 * Guess which column holds each field. The preset's own aliases win; then
 * any alias of the other preset; a column is used once. A header that is
 * the field's template header always matches.
 */
export function guessImportMapping(
  entity: ImportEntity,
  headers: readonly unknown[],
  preset: ImportPreset = "luna",
): ImportMapping {
  const keys = headers.map(importHeaderKey);
  const used = new Set<number>();
  const out: ImportMapping = {};
  for (const aliases of [presetAliases(preset), anyAliases]) {
    for (const def of IMPORT_FIELDS[entity]) {
      if (out[def.key] !== undefined) continue;
      const at = freeColumn(keys, aliases(def), used);
      if (at < 0) continue;
      out[def.key] = at;
      used.add(at);
    }
  }
  return out;
}

/** Opening stock names its item by SKU or barcode (either one). */
const namesNoStockItem = (entity: ImportEntity, mapping: ImportMapping) =>
  entity === "stock" &&
  [mapping.sku, mapping.barcode].every((c) => c === undefined);

/** The fields of `entity` the mapping must name. */
export function missingRequiredFields(
  entity: ImportEntity,
  mapping: ImportMapping,
): string[] {
  const missing = IMPORT_FIELDS[entity]
    .filter((d) => d.required && mapping[d.key] === undefined)
    .map((d) => d.key);
  if (namesNoStockItem(entity, mapping)) missing.push("sku");
  return missing;
}

/** What one row will do (dry run) or did (apply). */
export const IMPORT_ROW_ACTIONS = [
  "create",
  "update",
  "skip",
  "error",
] as const;
export type ImportRowAction = (typeof IMPORT_ROW_ACTIONS)[number];

export const IMPORT_RUN_STATUSES = ["applying", "paused", "done"] as const;
export type ImportRunStatus = (typeof IMPORT_RUN_STATUSES)[number];

/**
 * The image URLs of a cell: split on `|`, and on `,` where a new URL
 * starts (a comma inside a URL stays). Trimmed, blanks dropped, duplicates
 * dropped, in order.
 */
export function splitImageUrls(cell: string | null | undefined): string[] {
  const parts = String(cell ?? "")
    .split("|")
    .flatMap((p) => p.split(/,(?=\s*https?:\/\/)/i))
    .map((p) => p.trim())
    .filter(Boolean);
  return [...new Set(parts)];
}
