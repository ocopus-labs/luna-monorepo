import {
  CreditNoteError,
  amountInWordsInr,
  chargeForPrice,
  creditNoteDeadline,
  creditNoteWindowOpen,
  formatPaiseInr,
  formatPlatformNumber,
  isValidDocumentPrefix,
  platformFinancialYear,
  platformPlaceOfSupply,
  proRataCreditNote,
  rateBpOf,
  sequenceWidth,
  splitPlatformTax,
  stateTaxHead,
  type PlatformTaxSplit,
} from './platform-invoice';

/**
 * Our own GST invoices (Razorpay brief §8, BE-INV-03/04/05/07). Money/tax
 * path: every rule is proven here, not assumed.
 */
const KA = '29'; // Karnataka: the seller in these specs.
const KA_GSTIN = '29AAACO1234A1Z2';
const MH_GSTIN = '27AAPFU0939F1ZV';
const RATE = 1800;

describe('platformPlaceOfSupply (BE-INV-03)', () => {
  it('B2B in our state: intra-state (CGST + SGST), from the GSTIN', () => {
    expect(
      platformPlaceOfSupply({
        buyerGstin: KA_GSTIN,
        buyerStateCode: KA,
        sellerStateCode: KA,
      }),
    ).toEqual({
      stateCode: '29',
      stateName: 'Karnataka',
      supplyType: 'intra',
      b2b: true,
      basis: 'gstin',
    });
  });

  it('B2B in another state: inter-state (IGST), the GSTIN state wins', () => {
    const pos = platformPlaceOfSupply({
      buyerGstin: MH_GSTIN,
      buyerStateCode: null,
      sellerStateCode: KA,
    });
    expect(pos).toMatchObject({
      stateCode: '27',
      supplyType: 'inter',
      b2b: true,
      basis: 'gstin',
    });
  });

  it('normalises spacing and case in the GSTIN', () => {
    expect(
      platformPlaceOfSupply({
        buyerGstin: ' 27aapfu0939f1zv ',
        sellerStateCode: KA,
      }).stateCode,
    ).toBe('27');
  });

  it('B2C (no GSTIN): the billing state decides', () => {
    expect(
      platformPlaceOfSupply({
        buyerGstin: null,
        buyerStateCode: '27',
        sellerStateCode: KA,
      }),
    ).toMatchObject({
      stateCode: '27',
      supplyType: 'inter',
      b2b: false,
      basis: 'billing_state',
    });
    expect(
      platformPlaceOfSupply({
        buyerGstin: '',
        buyerStateCode: KA,
        sellerStateCode: KA,
      }),
    ).toMatchObject({
      supplyType: 'intra',
      b2b: false,
      basis: 'billing_state',
    });
  });

  it('no GSTIN and no state on record: our own state (intra-state)', () => {
    expect(platformPlaceOfSupply({ sellerStateCode: KA })).toMatchObject({
      stateCode: KA,
      supplyType: 'intra',
      b2b: false,
      basis: 'seller',
    });
  });

  it('refuses an invalid GSTIN (format and checksum), naming the field', () => {
    for (const bad of [
      '27AAPFU0939F1Z1',
      '27AAPFU0939',
      'XXAAPFU0939F1ZV',
      '99AAPFU0939F1ZV',
    ]) {
      expect(() =>
        platformPlaceOfSupply({ buyerGstin: bad, sellerStateCode: KA }),
      ).toThrow(
        expect.objectContaining({ name: 'PlaceOfSupplyError', field: 'gstin' }),
      );
    }
  });

  it('refuses a GSTIN whose state differs from the billing state', () => {
    expect(() =>
      platformPlaceOfSupply({
        buyerGstin: KA_GSTIN,
        buyerStateCode: '27',
        sellerStateCode: KA,
      }),
    ).toThrow('Your GSTIN is registered in Karnataka; choose Karnataka.');
  });

  it('refuses an unknown billing or seller state code', () => {
    expect(() =>
      platformPlaceOfSupply({ buyerStateCode: '99', sellerStateCode: KA }),
    ).toThrow(expect.objectContaining({ field: 'stateCode' }));
    expect(() => platformPlaceOfSupply({ sellerStateCode: '00' })).toThrow();
  });

  it('labels the state half UTGST in a UT without a legislature, SGST elsewhere', () => {
    expect(stateTaxHead('04')).toBe('UTGST'); // Chandigarh
    expect(stateTaxHead('38')).toBe('UTGST'); // Ladakh
    expect(stateTaxHead('35')).toBe('UTGST'); // Andaman & Nicobar
    expect(stateTaxHead('07')).toBe('SGST'); // Delhi has a legislature
    expect(stateTaxHead('34')).toBe('SGST'); // Puducherry has a legislature
    expect(stateTaxHead('29')).toBe('SGST');
  });
});

describe('tax split from the charged amount (BE-INV-04)', () => {
  // Plan prices ex-GST (D2), in paise: ₹299 / 699 / 1,199 / 2,990 / 6,990 / 11,990.
  const PRICES = [29_900, 69_900, 119_900, 299_000, 699_000, 1_199_000];

  it('charges price × 1.18 to the paisa (₹699 → ₹824.82)', () => {
    expect(chargeForPrice(69_900, RATE)).toBe(82_482);
    expect(PRICES.map((p) => chargeForPrice(p, RATE))).toEqual([
      35_282, 82_482, 141_482, 352_820, 824_820, 1_414_820,
    ]);
  });

  it.each(PRICES)(
    'price %i: the charge splits back to exactly the price, intra and inter',
    (price) => {
      const charged = chargeForPrice(price, RATE);
      const tax = charged - price;
      expect(splitPlatformTax(charged, RATE, 'intra')).toEqual({
        taxablePaise: price,
        cgstPaise: Math.ceil(tax / 2),
        sgstPaise: Math.floor(tax / 2),
        igstPaise: 0,
        totalPaise: charged,
      });
      expect(splitPlatformTax(charged, RATE, 'inter')).toEqual({
        taxablePaise: price,
        cgstPaise: 0,
        sgstPaise: 0,
        igstPaise: tax,
        totalPaise: charged,
      });
    },
  );

  it('₹699 intra-state: ₹699.00 + CGST ₹62.91 + SGST ₹62.91 = ₹824.82', () => {
    expect(splitPlatformTax(82_482, RATE, 'intra')).toEqual({
      taxablePaise: 69_900,
      cgstPaise: 6_291,
      sgstPaise: 6_291,
      igstPaise: 0,
      totalPaise: 82_482,
    });
  });

  it('0 and 1 paise', () => {
    expect(splitPlatformTax(0, RATE, 'intra')).toEqual({
      taxablePaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      totalPaise: 0,
    });
    expect(splitPlatformTax(1, RATE, 'intra')).toEqual({
      taxablePaise: 1,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
      totalPaise: 1,
    });
    expect(splitPlatformTax(1, RATE, 'inter').igstPaise).toBe(0);
  });

  it('an odd tax paisa goes to CGST (₹1.01: 86 + 8 + 7)', () => {
    expect(splitPlatformTax(101, RATE, 'intra')).toEqual({
      taxablePaise: 86,
      cgstPaise: 8,
      sgstPaise: 7,
      igstPaise: 0,
      totalPaise: 101,
    });
  });

  it('for every amount up to ₹100: heads sum to the charge, one rounding, CGST − SGST ∈ {0, 1}', () => {
    for (let c = 0; c <= 10_000; c++) {
      const expectedTaxable = Math.round((c * 100) / 118);
      for (const type of ['intra', 'inter'] as const) {
        const s = splitPlatformTax(c, RATE, type);
        expect(s.taxablePaise + s.cgstPaise + s.sgstPaise + s.igstPaise).toBe(
          c,
        );
        expect(s.totalPaise).toBe(c);
        // Float rounding agrees except at exact halves, which BigInt rounds up.
        expect(Math.abs(s.taxablePaise - expectedTaxable)).toBeLessThanOrEqual(
          1,
        );
        if (type === 'intra') {
          expect(s.igstPaise).toBe(0);
          expect(s.cgstPaise - s.sgstPaise).toBeGreaterThanOrEqual(0);
          expect(s.cgstPaise - s.sgstPaise).toBeLessThanOrEqual(1);
        } else {
          expect(s.cgstPaise + s.sgstPaise).toBe(0);
        }
      }
    }
  });

  it('refuses fractional or negative paise and a silly rate', () => {
    expect(() => splitPlatformTax(1.5, RATE, 'intra')).toThrow(RangeError);
    expect(() => splitPlatformTax(-1, RATE, 'intra')).toThrow(RangeError);
    expect(rateBpOf(18)).toBe(1800);
    expect(() => rateBpOf(101)).toThrow(RangeError);
  });
});

describe('numbering (BE-INV-05)', () => {
  // 31 Mar 2027 23:59 IST and 1 Apr 2027 00:10 IST (UTC still 31 Mar).
  const LAST_MINUTE = new Date('2027-03-31T18:29:00Z');
  const NEW_YEAR = new Date('2027-03-31T18:40:00Z');

  it('the financial year turns over at 00:00 IST on 1 April, not UTC', () => {
    expect(platformFinancialYear(LAST_MINUTE)).toBe('2026-27');
    expect(platformFinancialYear(NEW_YEAR)).toBe('2027-28');
    expect(platformFinancialYear(new Date('2026-10-12T06:00:00Z'))).toBe(
      '2026-27',
    );
  });

  it("formats the brief's series within 16 characters", () => {
    expect(formatPlatformNumber('OC', '2026-27', 123)).toBe('OC/26-27/000123');
    expect(formatPlatformNumber('OCCN', '2026-27', 12)).toBe(
      'OCCN/26-27/00012',
    );
    expect('OCCN/26-27/00012').toHaveLength(16);
    expect(sequenceWidth('OC')).toBe(6);
    expect(sequenceWidth('OCCN')).toBe(5);
  });

  it('refuses a number that would exceed 16 characters', () => {
    expect(() => formatPlatformNumber('OCCN', '2026-27', 100_000)).toThrow(
      RangeError,
    );
    expect(() => formatPlatformNumber('OC', '2026-27', 0)).toThrow(RangeError);
    expect(isValidDocumentPrefix('OCCNXYZ')).toBe(false);
    expect(isValidDocumentPrefix('oc')).toBe(false);
    expect(isValidDocumentPrefix('OC')).toBe(true);
  });
});

describe('credit notes (BE-INV-07, D11)', () => {
  const ISSUED = new Date('2026-10-12T06:00:00Z'); // FY 2026-27
  const intra = (charged: number) => splitPlatformTax(charged, RATE, 'intra');
  const ZERO: PlatformTaxSplit = {
    taxablePaise: 0,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise: 0,
    totalPaise: 0,
  };
  const add = (a: PlatformTaxSplit, b: PlatformTaxSplit): PlatformTaxSplit => ({
    taxablePaise: a.taxablePaise + b.taxablePaise,
    cgstPaise: a.cgstPaise + b.cgstPaise,
    sgstPaise: a.sgstPaise + b.sgstPaise,
    igstPaise: a.igstPaise + b.igstPaise,
    totalPaise: a.totalPaise + b.totalPaise,
  });

  it('the window closes at the end of 30 November after the FY, in IST', () => {
    const deadline = creditNoteDeadline(ISSUED);
    expect(deadline.toISOString()).toBe('2027-11-30T18:29:59.999Z');
    expect(
      creditNoteWindowOpen(ISSUED, new Date('2027-11-30T18:29:59.999Z')),
    ).toBe(true);
    expect(
      creditNoteWindowOpen(ISSUED, new Date('2027-11-30T18:30:00.000Z')),
    ).toBe(false);
    // An invoice dated 1 Apr 00:10 IST belongs to the next FY and window.
    expect(
      creditNoteDeadline(new Date('2027-03-31T18:40:00Z')).toISOString(),
    ).toBe('2028-11-30T18:29:59.999Z');
  });

  it('a full refund credits exactly every head of the invoice', () => {
    const inv = intra(82_482);
    expect(
      proRataCreditNote({
        invoice: inv,
        credited: ZERO,
        refundPaise: 82_482,
        supplyType: 'intra',
        invoiceIssuedAt: ISSUED,
        now: ISSUED,
      }),
    ).toEqual(inv);
  });

  it('a partial refund is pro-rata per head and adds up to the refund', () => {
    const inv = splitPlatformTax(824_820, RATE, 'inter');
    const cn = proRataCreditNote({
      invoice: inv,
      credited: ZERO,
      refundPaise: 412_410,
      supplyType: 'inter',
      invoiceIssuedAt: ISSUED,
      now: ISSUED,
    });
    expect(cn).toEqual({
      taxablePaise: 349_500,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 62_910,
      totalPaise: 412_410,
    });
  });

  it('repeated partial refunds never credit a head past the invoice and end exactly at it', () => {
    const inv = intra(141_482);
    let credited = ZERO;
    for (const part of [333, 33_333, 777, 50_001]) {
      const cn = proRataCreditNote({
        invoice: inv,
        credited,
        refundPaise: part,
        supplyType: 'intra',
        invoiceIssuedAt: ISSUED,
        now: ISSUED,
      });
      expect(cn.taxablePaise + cn.cgstPaise + cn.sgstPaise).toBe(part);
      credited = add(credited, cn);
      expect(credited.cgstPaise).toBeLessThanOrEqual(inv.cgstPaise);
      expect(credited.sgstPaise).toBeLessThanOrEqual(inv.sgstPaise);
      expect(credited.taxablePaise).toBeLessThanOrEqual(inv.taxablePaise);
    }
    const last = proRataCreditNote({
      invoice: inv,
      credited,
      refundPaise: inv.totalPaise - credited.totalPaise,
      supplyType: 'intra',
      invoiceIssuedAt: ISSUED,
      now: ISSUED,
    });
    expect(add(credited, last)).toEqual(inv);
  });

  it('refuses more than is left on the invoice', () => {
    const inv = intra(35_282);
    const credited = proRataCreditNote({
      invoice: inv,
      credited: ZERO,
      refundPaise: 30_000,
      supplyType: 'intra',
      invoiceIssuedAt: ISSUED,
      now: ISSUED,
    });
    expect(() =>
      proRataCreditNote({
        invoice: inv,
        credited,
        refundPaise: 5_283,
        supplyType: 'intra',
        invoiceIssuedAt: ISSUED,
        now: ISSUED,
      }),
    ).toThrow(expect.objectContaining({ reason: 'EXCEEDS_INVOICE' }));
  });

  it('refuses zero or negative amounts', () => {
    for (const bad of [0, -100, 1.5]) {
      expect(() =>
        proRataCreditNote({
          invoice: intra(35_282),
          credited: ZERO,
          refundPaise: bad,
          supplyType: 'intra',
          invoiceIssuedAt: ISSUED,
          now: ISSUED,
        }),
      ).toThrow(CreditNoteError);
    }
  });

  it('refuses after the window (CREDIT_NOTE_WINDOW_CLOSED)', () => {
    expect(() =>
      proRataCreditNote({
        invoice: intra(35_282),
        credited: ZERO,
        refundPaise: 100,
        supplyType: 'intra',
        invoiceIssuedAt: ISSUED,
        now: new Date('2027-12-01T00:00:00Z'),
      }),
    ).toThrow(expect.objectContaining({ reason: 'WINDOW_CLOSED' }));
  });
});

describe('amounts on the PDF (BE-INV-08)', () => {
  it('writes the total in Indian-English words', () => {
    expect(amountInWordsInr(82_482)).toBe(
      'Rupees eight hundred twenty-four and paise eighty-two only',
    );
    expect(amountInWordsInr(1_414_820)).toBe(
      'Rupees fourteen thousand one hundred forty-eight and paise twenty only',
    );
    expect(amountInWordsInr(1_234_567_800)).toBe(
      'Rupees one crore twenty-three lakh forty-five thousand six hundred seventy-eight only',
    );
    expect(amountInWordsInr(0)).toBe('Rupees zero only');
  });

  it('formats paise with en-IN grouping and no currency glyph', () => {
    expect(formatPaiseInr(82_482)).toBe('824.82');
    expect(formatPaiseInr(1_414_820)).toBe('14,148.20');
    expect(formatPaiseInr(5)).toBe('0.05');
  });
});
