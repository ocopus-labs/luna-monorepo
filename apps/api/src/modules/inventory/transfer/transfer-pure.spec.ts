import {
  allLinesAccounted,
  lineDiscrepancy,
  parseQtyBase,
  settleLine,
  sumMoney,
} from './transfer-math';
import {
  placeAtDestination,
  resolveCatalogLines,
  type StockLinkRecipe,
} from './transfer-lines';
import {
  addressPartsOf,
  challanQuantityTotal,
  transferChallanPdfDoc,
  transferEwbSource,
  type TransferDocInput,
} from './transfer-documents';

describe('transfer math (RX-09)', () => {
  const cost = '33.333333';
  const identity = (l: ReturnType<typeof settleLine>, sent: string) =>
    l.receivedValue
      .plus(l.damagedValue)
      .plus(l.shortValue)
      .minus(l.excessValue)
      .plus(l.roundingValue)
      .toFixed(2) === sent;

  it.each([
    ['three partial receipts of 1', '3', '0', '99.99', '0.01'],
    ['1 received + 1 damaged + 1 short', '1', '1', '33.33', '0.00'],
    ['2 received, 1 short', '2', '0', '66.66', '0.00'],
    ['4 received (excess)', '4', '0', '133.33', '0.00'],
  ])(
    'settles %s to the paisa (cost 100/3)',
    (_n, received, damaged, valueReceived, rounding) => {
      const l = settleLine({
        sentBase: '3',
        receivedBase: received,
        damagedBase: damaged,
        unitCostBase: cost,
        valueSent: '100.00',
        valueReceived,
      });
      expect(identity(l, '100.00')).toBe(true);
      expect(l.roundingValue.toFixed(2)).toBe(rounding);
      for (const v of [l.shortValue, l.damagedValue, l.excessValue]) {
        expect(v.isNegative()).toBe(false);
      }
    },
  );

  it('values short, excess and damaged at the dispatched cost, per row to the paisa', () => {
    const d = lineDiscrepancy({
      sentBase: '6',
      receivedBase: '4',
      damagedBase: '1',
      unitCostBase: '333.333333',
    });
    expect(d.shortBase.toFixed(3)).toBe('1.000');
    expect(d.excessBase.toFixed(3)).toBe('0.000');
    expect(d.shortValue.toFixed(2)).toBe('333.33');
    expect(d.damagedValue.toFixed(2)).toBe('333.33');
    expect(d.receivedValue.toFixed(2)).toBe('1333.33');
    const x = lineDiscrepancy({
      sentBase: '2',
      receivedBase: '3',
      damagedBase: '0',
      unitCostBase: '10',
    });
    expect(x.excessBase.toFixed(3)).toBe('1.000');
    expect(x.excessValue.toFixed(2)).toBe('10.00');
    expect(x.shortValue.toFixed(2)).toBe('0.00');
  });

  it('a line is accounted when received + damaged reaches what was sent', () => {
    expect(
      allLinesAccounted([
        { sentBase: '5', receivedBase: '4', damagedBase: '1' },
        { sentBase: '0', receivedBase: '0', damagedBase: '0' },
      ]),
    ).toBe(true);
    expect(
      allLinesAccounted([
        { sentBase: '5', receivedBase: '4.999', damagedBase: '0' },
      ]),
    ).toBe(false);
  });

  it('sums paisa values exactly and parses quantities defensively', () => {
    expect(sumMoney(['0.10', '0.20', '0.30']).toFixed(2)).toBe('0.60');
    expect(parseQtyBase(1.2345, { allowZero: false })?.toFixed(3)).toBe(
      '1.235',
    );
    expect(parseQtyBase(0, { allowZero: false })).toBeNull();
    expect(parseQtyBase(0, { allowZero: true })?.toFixed(3)).toBe('0.000');
    expect(parseQtyBase(-1, { allowZero: true })).toBeNull();
    expect(parseQtyBase('abc', { allowZero: true })).toBeNull();
    expect(parseQtyBase(1e12, { allowZero: true })).toBeNull();
  });
});

/** The `response` body of what `fn` throws. */
function thrown(fn: () => unknown): Record<string, unknown> {
  try {
    fn();
  } catch (e) {
    return (e as { response: Record<string, unknown> }).response;
  }
  throw new Error('expected a throw');
}

describe('transfer lines (RX-09)', () => {
  const recipes: StockLinkRecipe[] = [
    {
      ownerType: 'catalog_option',
      menuItemId: 'kurta',
      optionId: 'v-m',
      lines: [{ inventoryItemId: 'inv-m' }],
    },
    {
      ownerType: 'catalog_option',
      menuItemId: 'kurta',
      optionId: 'v-l',
      lines: [{ inventoryItemId: 'a' }, { inventoryItemId: 'b' }],
    },
  ];
  const items = new Map([
    [
      'kurta',
      {
        id: 'kurta',
        name: 'Kurta',
        taxCode: '6211',
        variantAxes: [{ key: 'size', label: 'Size' }],
        variants: [
          { id: 'v-m', values: { size: 'M' } },
          { id: 'v-l', values: { size: 'L' } },
        ],
      },
    ],
  ]);

  it('resolves a variant to its one stock item, refuses an ambiguous or missing link', () => {
    const out = resolveCatalogLines(
      [{ index: 0, catalogItemId: 'kurta', variantId: 'v-m' }],
      items,
      recipes,
    );
    expect(out.get(0)).toMatchObject({
      inventoryItemId: 'inv-m',
      description: 'Kurta · M',
      hsn: '6211',
    });
    expect(
      thrown(() =>
        resolveCatalogLines(
          [{ index: 0, catalogItemId: 'kurta', variantId: 'v-l' }],
          items,
          recipes,
        ),
      ),
    ).toMatchObject({
      code: 'TRANSFER_LINE_NO_STOCK_LINK',
    });
    expect(
      thrown(() =>
        resolveCatalogLines(
          [{ index: 0, catalogItemId: 'kurta' }],
          items,
          recipes,
        ),
      ),
    ).toMatchObject({
      details: { index: 0, reason: 'variant_required' },
    });
    expect(
      thrown(() =>
        resolveCatalogLines(
          [{ index: 1, catalogItemId: 'gone' }],
          items,
          recipes,
        ),
      ),
    ).toMatchObject({ code: 'TRANSFER_LINE_INVALID' });
  });

  it('places at the destination: earlier choice, then variant link, then SKU (case-insensitive, active only)', () => {
    const dest = [
      {
        id: 'inv-m',
        sku: 'X',
        baseUnit: 'pc',
        isActive: true,
        trackStock: true,
      },
      {
        id: 'by-sku',
        sku: 'kur-l',
        baseUnit: 'pc',
        isActive: true,
        trackStock: true,
      },
      {
        id: 'old',
        sku: 'KUR-S',
        baseUnit: 'pc',
        isActive: false,
        trackStock: true,
      },
    ];
    const placed = placeAtDestination(
      [
        {
          lineId: '1',
          sku: 'KUR-M',
          name: 'M',
          catalogItemId: 'kurta',
          variantId: 'v-m',
          toItemId: null,
        },
        {
          lineId: '2',
          sku: 'KUR-L',
          name: 'L',
          catalogItemId: 'kurta',
          variantId: 'v-l',
          toItemId: null,
        },
        {
          lineId: '3',
          sku: 'KUR-S',
          name: 'S',
          catalogItemId: null,
          variantId: null,
          toItemId: null,
        },
        {
          lineId: '4',
          sku: 'any',
          name: 'kept',
          catalogItemId: null,
          variantId: null,
          toItemId: 'kept-id',
        },
      ],
      recipes,
      dest,
    );
    expect(Object.fromEntries(placed)).toEqual({
      '1': 'inv-m',
      '2': 'by-sku',
      '3': null,
      '4': 'kept-id',
    });
  });
});

describe('transfer documents (RX-09)', () => {
  const input: TransferDocInput = {
    challanNumber: 'WH2627/T000004',
    challanDate: '2026-10-25',
    consigner: {
      name: 'Trendz DC',
      addressLines: ['1 Link Rd'],
      gstin: '27AAACR5055K1Z7',
      stateCode: '27',
      pin: '400053',
      place: 'Mumbai',
    },
    consignee: {
      name: 'Trendz Andheri',
      addressLines: [],
      gstin: '27AAACR5055K1Z7',
      stateCode: '27',
      pin: null,
      place: null,
    },
    lines: [
      {
        lineNo: 1,
        name: 'Kurta · M',
        sku: 'KUR-M',
        hsnCode: '6211',
        baseUnit: 'pc',
        qtySent: '6.000',
        unitCost: '400.000000',
        value: '2400.00',
      },
      {
        lineNo: 2,
        name: 'Kurta · L',
        sku: 'KUR-L',
        hsnCode: null,
        baseUnit: 'pc',
        qtySent: '0.000',
        unitCost: '0.000000',
        value: '0.00',
      },
    ],
    value: '2400.00',
    currency: 'INR',
    note: null,
    renderedAt: new Date('2026-10-25T10:00:00Z'),
  };

  it('prints a Rule 55 challan: number, date, both GSTINs, HSN, quantity, value, no tax', () => {
    const doc = JSON.stringify(transferChallanPdfDoc(input));
    for (const text of [
      'DELIVERY CHALLAN',
      'WH2627/T000004',
      '25 Oct 2026',
      'GSTIN 27AAACR5055K1Z7',
      '6211',
      '6 pcs',
      '2400.00',
      'Not a tax invoice',
      'Authorised signatory',
    ]) {
      expect(doc).toContain(text);
    }
  });

  it('CQ-24: totals the pieces per unit and leaves a receiver block to sign', () => {
    expect(
      challanQuantityTotal([
        { qtySent: '6.000', baseUnit: 'pc' },
        { qtySent: '0.500', baseUnit: 'g' },
        { qtySent: '4.000', baseUnit: 'pc' },
        { qtySent: '1000.250', baseUnit: 'g' },
      ]),
    ).toBe('10 pcs · 1000.75 g');
    const doc = transferChallanPdfDoc(input);
    expect(doc).toMatchSnapshot();
    const text = JSON.stringify(doc);
    for (const t of [
      'Total quantity',
      '6 pcs',
      'RECEIVED BY TRENDZ ANDHERI',
      'Name  ',
      'Signature  ',
      'Date  ',
      'Pieces received',
    ]) {
      expect(text).toContain(t);
    }
  });

  it('is an own-use CHL source for the e-way bill, without the lines not sent', () => {
    const src = transferEwbSource('t-1', input);
    expect(src).toMatchObject({
      docType: 'CHL',
      subSupplyType: 5,
      sourceKind: 'transfer',
      sourceId: 't-1',
      value: '2400.00',
      interState: false,
    });
    expect(src.lines).toEqual([
      {
        hsn: '6211',
        description: 'Kurta · M',
        quantity: '6.000',
        unit: 'PCS',
        taxableValue: '2400.00',
      },
    ]);
  });

  it('reads the address parts the challan prints', () => {
    expect(
      addressPartsOf({
        street: '1 Link Rd',
        city: 'Mumbai',
        state: 'MH',
        postalCode: '400053',
      }),
    ).toEqual({
      lines: ['1 Link Rd', 'Mumbai, MH, 400053'],
      pin: '400053',
      place: 'Mumbai',
    });
    expect(addressPartsOf(null)).toEqual({ lines: [], pin: null, place: null });
  });
});
