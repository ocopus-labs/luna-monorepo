import Ajv from 'ajv';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import {
  DELIVERY_FEE_TAX_LINE_ID,
  EWAY_BILL_SCHEMA_VERSION,
  EWAY_BILL_VEHICLE_SCHEMA_VERSION,
  gstinCheckCharacter,
} from '@ocopus/domain';
import {
  invoiceLines,
  invoiceOtherCharges,
} from '../../einvoice/irp/irp-payload';
import { nicEinvoiceSchema } from '../../einvoice/irp/schema/nic-schema';
import { nicEwbBulkSchema, nicEwbVehicleSchema } from './schema/ewb-schema';
import {
  buildEwbBill,
  buildEwbVehicleUpdate,
  ewbBulkFile,
  ewbExtraValue,
  ewbText,
  ewbValueLines,
  ewbVehicleFile,
  irpEwbDetails,
  type EwbBill,
  type EwbBillInput,
  type EwbParty,
} from './ewb-payload';

/**
 * RX-25: the e-way bill bulk entry Luna writes. Money: the entry's totals
 * are the invoice's to the paisa. Shape: every file validates against the
 * vendored NIC schema (bulk generation v1.0.0621, vehicle update v1.0.0621).
 */

const gstin = (first14: string) => `${first14}${gstinCheckCharacter(first14)}`;
const SELLER_GSTIN = gstin('27AAPFU0939F1Z');
const BUYER_MH = gstin('27AABCK1234M1Z');
const BUYER_KA = gstin('29AABCK1234M1Z');
const D = (n: number | string) => new Prisma.Decimal(n);

const ajv = new Ajv({
  strict: false,
  allErrors: true,
  unicodeRegExp: false,
  multipleOfPrecision: 8,
});
const validateBulk = ajv.compile(nicEwbBulkSchema());
const validateVehicle = ajv.compile(nicEwbVehicleSchema());
const validateEwbDtls = new Ajv({
  strict: false,
  allErrors: true,
  unicodeRegExp: false,
}).compile((nicEinvoiceSchema().properties as Record<string, object>).EwbDtls);

function expectBulkValid(bills: EwbBill[]) {
  const file = ewbBulkFile(bills);
  if (!validateBulk(file)) {
    throw new Error(JSON.stringify(validateBulk.errors, null, 2));
  }
  return file;
}

const seller: EwbParty = {
  gstin: SELLER_GSTIN,
  legalName: 'Kapda House Private Limited',
  address1: '12, M.G. Road',
  place: 'Pune',
  pin: '411001',
  stateCode: '27',
};
const buyer = (g = BUYER_MH): EwbParty => ({
  gstin: g,
  legalName: 'Shree Traders (Wholesale)',
  address1: '4 Laxmi Road',
  place: g.startsWith('29') ? 'Bengaluru' : 'Pune',
  pin: g.startsWith('29') ? '560001' : '411002',
  stateCode: g.slice(0, 2),
});

/** 40 shirts at 5 % and 30 jackets at 18 %, intra-state, ₹1.2 L. */
const intraPricing = {
  subtotal: 110000,
  discountAmount: 0,
  total: 120600,
  taxBreakdown: {
    regime: 'gst_india',
    items: [
      {
        itemId: 'l1',
        itemName: 'Cotton shirt "Slim"',
        taxCode: '6205',
        taxableValue: 50000,
        taxRate: 5,
        components: [
          { name: 'CGST', rate: 2.5, amount: 1250 },
          { name: 'SGST', rate: 2.5, amount: 1250 },
        ],
      },
      {
        itemId: 'l2',
        itemName: 'Jacket',
        taxCode: '620193',
        taxableValue: 57711.86,
        taxRate: 18,
        components: [
          { name: 'CGST', rate: 9, amount: 5194.07 },
          { name: 'SGST', rate: 9, amount: 5194.07 },
        ],
      },
    ],
  },
};
const intraItems = [
  { id: 'l1', quantity: 40 },
  { id: 'l2', quantity: 30 },
];

const transport = {
  mode: '1' as const,
  vehicleNo: 'MH 12 AB 1234',
  vehicleType: 'R' as const,
};

const input = (over: Partial<EwbBillInput> = {}): EwbBillInput => ({
  docType: 'INV',
  subSupplyType: 1,
  docNumber: 'INV2627/000123',
  docDate: '2026-10-25',
  seller,
  buyer: buyer(),
  lines: invoiceLines(intraPricing, intraItems),
  otherCharges: invoiceOtherCharges(intraPricing),
  value: D(intraPricing.total),
  distanceKm: 18,
  transport,
  ...over,
});

const sumParts = (b: EwbBill) =>
  D(b.totalValue as number)
    .plus(b.cgstValue as number)
    .plus(b.sgstValue as number)
    .plus(b.igstValue as number)
    .plus(b.cessValue as number)
    .plus(b.TotNonAdvolVal as number)
    .plus(b.OthValue as number);

describe('the vendored NIC schemas', () => {
  it('pins version 1.0.0621 for both files', () => {
    expect(EWAY_BILL_SCHEMA_VERSION).toBe('1.0.0621');
    expect(EWAY_BILL_VEHICLE_SCHEMA_VERSION).toBe('1.0.0621');
  });

  it('checks every bill and item (the tuple `items` repaired)', () => {
    const s = nicEwbBulkSchema() as {
      properties: {
        billLists: { items: { properties: { itemList: { items: object } } } };
      };
    };
    expect(Array.isArray(s.properties.billLists.items)).toBe(false);
    expect(
      Array.isArray(s.properties.billLists.items.properties.itemList.items),
    ).toBe(false);
  });

  it("NIC's own vehicle-update sample validates against the repaired schema", () => {
    const sample: unknown = JSON.parse(
      readFileSync(
        join(__dirname, 'schema', 'nic-ewb-vehicle-update-sample.json'),
        'utf8',
      ),
    );
    expect(validateVehicle(sample)).toBe(true);
  });

  it('a bill missing a required field is refused (the schema bites)', () => {
    const { bill } = buildEwbBill(input());
    const broken = { ...bill! };
    delete broken.toPincode;
    expect(validateBulk(ewbBulkFile([broken]))).toBe(false);
  });
});

describe('buildEwbBill', () => {
  it('is schema-valid and equals the invoice to the paisa', () => {
    const { bill, problems } = buildEwbBill(input());
    expect(problems).toEqual([]);
    const file = expectBulkValid([bill!]);
    expect(file.version).toBe('1.0.0621');
    expect(bill).toMatchObject({
      userGstin: SELLER_GSTIN,
      supplyType: 'O',
      subSupplyType: 1,
      docType: 'INV',
      docNo: 'INV2627/000123',
      docDate: '25/10/2026',
      transType: 1,
      fromGstin: SELLER_GSTIN,
      fromPincode: 411001,
      fromStateCode: 27,
      actualFromStateCode: 27,
      toGstin: BUYER_MH,
      toPincode: 411002,
      toStateCode: 27,
      totalValue: 107711.86,
      cgstValue: 6444.07,
      sgstValue: 6444.07,
      igstValue: 0,
      totInvValue: 120600,
      transMode: 1,
      transDistance: 18,
      vehicleNo: 'MH12AB1234',
      vehicleType: 'R',
      mainHsnCode: '620193',
    });
    expect(sumParts(bill!).toNumber()).toBe(120600);
    // No fee, no rounding: nothing in OthValue.
    expect(bill!.OthValue).toBe(0);
    const items = bill!.itemList as Array<Record<string, unknown>>;
    expect(items).toEqual([
      expect.objectContaining({
        itemNo: 1,
        hsnCode: '6205',
        quantity: 40,
        qtyUnit: 'NOS',
        taxableAmount: 50000,
        cgstRate: 2.5,
        sgstRate: 2.5,
        igstRate: 0,
      }),
      expect.objectContaining({
        itemNo: 2,
        hsnCode: '620193',
        taxableAmount: 57711.86,
        cgstRate: 9,
        sgstRate: 9,
      }),
    ]);
    // The portal's text rule: no quotes or brackets.
    expect(items[0].productName).toBe('Cotton shirt Slim');
    expect(bill!.toTrdName).toBe('Shree Traders Wholesale');
    // No phone or email anywhere.
    expect(JSON.stringify(bill)).not.toMatch(/phone|email|@/i);
  });

  it('inter-state: IGST heads and rates, the buyer state as destination', () => {
    const pricing = {
      total: 59000,
      taxBreakdown: {
        items: [
          {
            itemId: 'l1',
            itemName: 'Saree',
            taxCode: '5407',
            taxableValue: 50000,
            taxRate: 18,
            components: [{ name: 'IGST', rate: 18, amount: 9000 }],
          },
        ],
      },
    };
    const { bill, problems } = buildEwbBill(
      input({
        buyer: buyer(BUYER_KA),
        lines: invoiceLines(pricing, [{ id: 'l1', quantity: 10 }]),
        otherCharges: invoiceOtherCharges(pricing),
        value: D(59000),
        distanceKm: 1420,
      }),
    );
    expect(problems).toEqual([]);
    expectBulkValid([bill!]);
    expect(bill).toMatchObject({
      toStateCode: 29,
      actualToStateCode: 29,
      igstValue: 9000,
      cgstValue: 0,
      totInvValue: 59000,
    });
    expect((bill!.itemList as Array<Record<string, number>>)[0]).toMatchObject({
      igstRate: 18,
      cgstRate: 0,
      sgstRate: 0,
    });
  });

  it('an untaxed delivery fee goes in OthValue; a taxed one is its own line', () => {
    const untaxed = { ...intraPricing, deliveryFee: 500, total: 121100 };
    const a = buildEwbBill(
      input({
        otherCharges: invoiceOtherCharges(untaxed),
        value: D(121100),
      }),
    ).bill!;
    expect(a.OthValue).toBe(500);
    expect(sumParts(a).toNumber()).toBe(121100);
    expectBulkValid([a]);

    const taxed = {
      ...intraPricing,
      deliveryFee: 500,
      total: 121190,
      taxBreakdown: {
        ...intraPricing.taxBreakdown,
        items: [
          ...intraPricing.taxBreakdown.items,
          {
            itemId: DELIVERY_FEE_TAX_LINE_ID,
            itemName: 'Delivery',
            taxCode: '996812',
            taxableValue: 500,
            taxRate: 18,
            components: [
              { name: 'CGST', rate: 9, amount: 45 },
              { name: 'SGST', rate: 9, amount: 45 },
            ],
          },
        ],
      },
    };
    const b = buildEwbBill(
      input({
        lines: invoiceLines(taxed, intraItems),
        otherCharges: invoiceOtherCharges(taxed),
        value: D(121190),
      }),
    ).bill!;
    expect(b.OthValue).toBe(0);
    const items = b.itemList as Array<Record<string, unknown>>;
    expect(items[2]).toMatchObject({ hsnCode: '996812', qtyUnit: 'OTH' });
    // The service line never becomes the main HSN.
    expect(b.mainHsnCode).toBe('620193');
    expect(sumParts(b).toNumber()).toBe(121190);
    expectBulkValid([b]);
  });

  it('200 random invoices: the parts always equal the value, and validate', () => {
    let seed = 25;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const bills: EwbBill[] = [];
    for (let n = 0; n < 200; n++) {
      const items = Array.from(
        { length: 1 + Math.floor(rnd() * 6) },
        (_, i) => {
          const taxable = Math.round(rnd() * 5_000_000) / 100;
          const rate = [5, 12, 18, 28][Math.floor(rnd() * 4)];
          const half = Math.round(taxable * rate * 0.5) / 100;
          return {
            itemId: `l${i}`,
            itemName: `Item ${i}`,
            taxCode: '6109',
            taxableValue: taxable,
            taxRate: rate,
            components: [
              { name: 'CGST', rate: rate / 2, amount: half },
              { name: 'SGST', rate: rate / 2, amount: half },
            ],
          };
        },
      );
      const total = items
        .reduce(
          (s, i) => s.plus(i.taxableValue).plus(i.components[0].amount * 2),
          D(0),
        )
        .plus(Math.round(rnd() * 100 - 50) / 100)
        .toDecimalPlaces(2);
      const pricing = { total: total.toNumber(), taxBreakdown: { items } };
      const { bill, problems } = buildEwbBill(
        input({
          lines: invoiceLines(
            pricing,
            items.map((i) => ({
              id: i.itemId,
              quantity: 1 + Math.floor(rnd() * 9),
            })),
          ),
          otherCharges: D(0),
          value: total,
        }),
      );
      expect(problems).toEqual([]);
      expect(sumParts(bill!).toFixed(2)).toBe(total.toFixed(2));
      expect(bill!.totInvValue).toBe(total.toNumber());
      bills.push(bill!);
    }
    expectBulkValid(bills.slice(0, 100));
    expectBulkValid(bills.slice(100));
  });

  it('Part-A only (a transporter, no vehicle) writes the Part-B fields empty', () => {
    const { bill, problems } = buildEwbBill(
      input({
        transport: {
          mode: '1',
          transporterId: '29AKLPM8755F1Z2',
          transporterName: 'BKP Logistics',
        },
      }),
    );
    expect(problems).toEqual([]);
    expectBulkValid([bill!]);
    expect(bill).toMatchObject({
      transporterId: '29AKLPM8755F1Z2',
      transporterName: 'BKP Logistics',
      transMode: 0,
      vehicleNo: '',
      vehicleType: '',
      transDocNo: '',
      transDocDate: '',
    });
  });

  it('rail writes the transport document and its date', () => {
    const { bill } = buildEwbBill(
      input({
        distanceKm: 900,
        transport: {
          mode: '2',
          transDocNo: 'RR/4567',
          transDocDate: '2026-10-26',
        },
      }),
    );
    expectBulkValid([bill!]);
    expect(bill).toMatchObject({
      transMode: 2,
      transDocNo: 'RR/4567',
      transDocDate: '26/10/2026',
      vehicleNo: '',
    });
  });

  it('says what blocks a bill', () => {
    const r = buildEwbBill(
      input({
        seller: { ...seller, pin: null },
        buyer: { ...buyer(), pin: '12' },
        docNumber: '/BAD',
        distanceKm: null,
        transport: null,
      }),
    );
    expect(r.bill).toBeNull();
    expect(r.problems).toEqual(
      expect.arrayContaining([
        'seller_pin',
        'buyer_pin',
        'doc_number_format',
        'distance_missing',
        'transport_missing',
      ]),
    );
  });

  it('services only: no goods to move', () => {
    const pricing = {
      total: 118000,
      taxBreakdown: {
        items: [
          {
            itemId: 'l1',
            itemName: 'Alteration',
            taxCode: '998821',
            taxableValue: 100000,
            taxRate: 18,
            components: [
              { name: 'CGST', rate: 9, amount: 9000 },
              { name: 'SGST', rate: 9, amount: 9000 },
            ],
          },
        ],
      },
    };
    const r = buildEwbBill(
      input({
        lines: invoiceLines(pricing, []),
        value: D(118000),
        otherCharges: D(0),
      }),
    );
    expect(r.problems).toEqual(['no_goods']);
  });

  it('a value over ₹1 away from the lines is a totals mismatch', () => {
    const r = buildEwbBill(input({ value: D(120602) }));
    expect(r.problems).toEqual(['totals_mismatch']);
    // Within a rupee it is rounding.
    const near = buildEwbBill(input({ value: D(120600.6) })).bill!;
    expect(near.OthValue).toBe(0.6);
    expect(sumParts(near).toNumber()).toBe(120600.6);
  });

  it('more than 250 items is refused', () => {
    const items = Array.from({ length: 251 }, (_, i) => ({
      itemId: `l${i}`,
      itemName: 'Sock',
      taxCode: '6115',
      taxableValue: 100,
      taxRate: 5,
      components: [
        { name: 'CGST', rate: 2.5, amount: 2.5 },
        { name: 'SGST', rate: 2.5, amount: 2.5 },
      ],
    }));
    const r = buildEwbBill(
      input({
        lines: invoiceLines({ taxBreakdown: { items } }, []),
        value: D(26355),
        otherCharges: D(0),
      }),
    );
    expect(r.problems).toContain('too_many_items');
  });

  it('the threshold sees each line with its tax', () => {
    expect(ewbValueLines(invoiceLines(intraPricing, intraItems))).toEqual([
      { hsn: '6205', value: 52500 },
      { hsn: '620193', value: 68100 },
    ]);
  });

  it('ewbText keeps only what the portal accepts', () => {
    expect(ewbText('Shop #4, "A" Wing (1st floor) ₹', 100)).toBe(
      'Shop #4, A Wing 1st floor',
    );
  });
});

describe('what the threshold and the states see', () => {
  it('a 0 % line is exempt, the delivery fee line incidental, the rest goods', () => {
    const pricing = {
      total: 52500 + 2000 + 590 + 300,
      deliveryFee: 300,
      taxBreakdown: {
        items: [
          ...intraPricing.taxBreakdown.items.slice(0, 1),
          {
            itemId: 'l9',
            itemName: 'Fresh vegetables',
            taxCode: '0709',
            taxableValue: 2000,
            taxRate: 0,
            components: [],
          },
          {
            itemId: DELIVERY_FEE_TAX_LINE_ID,
            itemName: 'Delivery',
            taxCode: '996812',
            taxableValue: 500,
            taxRate: 18,
            components: [
              { name: 'CGST', rate: 9, amount: 45 },
              { name: 'SGST', rate: 9, amount: 45 },
            ],
          },
        ],
      },
    };
    const lines = invoiceLines(pricing, []);
    expect(ewbValueLines(lines)).toEqual([
      { hsn: '6205', value: 52500 },
      { hsn: '0709', value: 2000, exempt: true },
      { hsn: '996812', value: 590, incidental: true },
    ]);
    // The untaxed rest (here a ₹300 fee) and rounding: counted as extra.
    expect(ewbExtraValue(lines, D(pricing.total))).toBe(300);
  });

  it('CGST + SGST to a buyer registered in another state is held back', () => {
    const r = buildEwbBill(input({ buyer: buyer(BUYER_KA) }));
    expect(r.problems).toEqual(['state_mismatch']);
  });
});

describe('Part-B (vehicle update) file', () => {
  it('validates against the vendored vehicle schema', () => {
    const update = buildEwbVehicleUpdate({
      ewbNo: '271008683051',
      transport: { mode: '1', vehicleNo: 'mh-14-cd-9876', vehicleType: 'R' },
      fromPlace: 'Pune',
      fromStateCode: '27',
      reason: '1',
    });
    const file = ewbVehicleFile(SELLER_GSTIN, [update]);
    if (!validateVehicle(file)) {
      throw new Error(JSON.stringify(validateVehicle.errors, null, 2));
    }
    expect(file).toEqual({
      version: '1.0.0621',
      userGstin: SELLER_GSTIN,
      vehicleUpdts: [
        {
          ewbno: 271008683051,
          transMode: 1,
          vehicleType: 'R',
          vehicleNo: 'MH14CD9876',
          docNo: '',
          docDate: '',
          fromPlace: 'Pune',
          fromState: 27,
          reason: 1,
          remark: '',
        },
      ],
    });
  });

  it('first-time Part-B by rail carries the RR', () => {
    const update = buildEwbVehicleUpdate({
      ewbNo: '271008683051',
      transport: {
        mode: '2',
        transDocNo: 'FSBC123456789',
        transDocDate: '2026-10-27',
      },
      fromPlace: null,
      fromStateCode: '27',
      reason: '4',
    });
    expect(validateVehicle(ewbVehicleFile(SELLER_GSTIN, [update]))).toBe(true);
    expect(update).toMatchObject({
      transMode: 2,
      vehicleNo: '',
      docNo: 'FSBC123456789',
      docDate: '27/10/2026',
      fromPlace: 'NA',
      reason: 4,
    });
  });
});

describe('irpEwbDetails (e-invoice EwbDtls)', () => {
  it('validates against the INV-01 EwbDtls schema, never with empty strings', () => {
    const full = irpEwbDetails(120, {
      mode: '1',
      vehicleNo: 'MH12AB1234',
      vehicleType: 'R',
      transporterId: '29AKLPM8755F1Z2',
      transporterName: 'BKP Logistics',
      transDocNo: 'LR-55',
      transDocDate: '2026-10-25',
    });
    expect(validateEwbDtls(full)).toBe(true);
    expect(full).toEqual({
      Distance: 120,
      TransId: '29AKLPM8755F1Z2',
      TransName: 'BKP Logistics',
      TransMode: '1',
      VehNo: 'MH12AB1234',
      VehType: 'R',
      TransDocNo: 'LR-55',
      TransDocDt: '25/10/2026',
    });
    const partA = irpEwbDetails(0, {
      mode: '1',
      transporterId: '29AKLPM8755F1Z2',
    });
    expect(validateEwbDtls(partA)).toBe(true);
    expect(partA).toEqual({ Distance: 0, TransId: '29AKLPM8755F1Z2' });
  });
});
