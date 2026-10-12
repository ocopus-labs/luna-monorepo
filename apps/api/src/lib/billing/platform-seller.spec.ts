import {
  DEFAULT_PLATFORM_SAC,
  platformInvoiceBootProblems,
  platformInvoiceConfig,
} from './platform-seller';

/** BE-INV-02 seller config and BE-INV-11 boot checks. */
const KEYS = [
  'PLATFORM_SELLER_LEGAL_NAME',
  'PLATFORM_SELLER_TRADE_NAME',
  'PLATFORM_SELLER_GSTIN',
  'PLATFORM_SELLER_ADDRESS',
  'PLATFORM_SELLER_STATE_CODE',
  'PLATFORM_SELLER_CIN',
  'PLATFORM_SELLER_INVOICE_EMAIL',
  'PLATFORM_SELLER_SIGNATORY',
  'PLATFORM_SAC_CODE',
  'PLATFORM_INVOICE_PREFIX',
  'PLATFORM_CREDIT_NOTE_PREFIX',
  'PLATFORM_EINVOICE_ENABLED',
  'BILLING_GST_RATE_PERCENT',
];

const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function complete() {
  process.env.PLATFORM_SELLER_LEGAL_NAME = 'Example Labs Private Limited';
  process.env.PLATFORM_SELLER_TRADE_NAME = 'Ocopus Labs';
  process.env.PLATFORM_SELLER_GSTIN = '29AAACO1234A1Z2';
  process.env.PLATFORM_SELLER_ADDRESS = '1 Example Road, Bengaluru 560001';
}

describe('platformInvoiceConfig', () => {
  it('builds the seller snapshot: PAN from the GSTIN, state from its prefix, SAC 998315 by default', () => {
    complete();
    const cfg = platformInvoiceConfig();
    expect(cfg.problems).toEqual([]);
    expect(cfg.sac).toBe(DEFAULT_PLATFORM_SAC);
    expect(cfg.sac).toBe('998315');
    expect(cfg.rateBp).toBe(1800);
    expect(cfg.invoicePrefix).toBe('OC');
    expect(cfg.creditNotePrefix).toBe('OCCN');
    expect(cfg.einvoiceEnabled).toBe(false);
    expect(cfg.seller).toEqual({
      legalName: 'Example Labs Private Limited',
      tradeName: 'Ocopus Labs',
      gstin: '29AAACO1234A1Z2',
      pan: 'AAACO1234A',
      address: '1 Example Road, Bengaluru 560001',
      stateCode: '29',
      stateName: 'Karnataka',
      cin: null,
      email: null,
      signatory: null,
    });
  });

  it('is incomplete without name, address or GSTIN', () => {
    const cfg = platformInvoiceConfig();
    expect(cfg.seller).toBeNull();
    expect(cfg.problems).toEqual(
      expect.arrayContaining([
        'PLATFORM_SELLER_LEGAL_NAME is not set',
        'PLATFORM_SELLER_ADDRESS is not set',
        'PLATFORM_SELLER_GSTIN is not set',
      ]),
    );
  });

  it("refuses a bad checksum, a state that is not the GSTIN's, and a bad SAC or prefix", () => {
    complete();
    process.env.PLATFORM_SELLER_GSTIN = '29AAACO1234A1Z3';
    expect(platformInvoiceConfig().problems[0]).toMatch(/GSTIN is invalid/);
    complete();
    process.env.PLATFORM_SELLER_STATE_CODE = '27';
    expect(platformInvoiceConfig().problems).toContain(
      'PLATFORM_SELLER_STATE_CODE does not match the state in PLATFORM_SELLER_GSTIN',
    );
    complete();
    process.env.PLATFORM_SAC_CODE = '9983';
    process.env.PLATFORM_CREDIT_NOTE_PREFIX = 'OC';
    expect(platformInvoiceConfig().problems).toEqual(
      expect.arrayContaining([
        'PLATFORM_SAC_CODE must be the six-digit SAC',
        'Invoices and credit notes need different prefixes',
      ]),
    );
  });
});

describe('platformInvoiceBootProblems', () => {
  it('production with own invoices required refuses an incomplete seller', () => {
    expect(
      platformInvoiceBootProblems({
        ownInvoicesRequired: true,
        production: true,
        einvoiceProviderAvailable: false,
      }),
    ).toEqual(expect.arrayContaining(['PLATFORM_SELLER_GSTIN is not set']));
  });

  it('Dodo as merchant of record (or dev) boots without a seller', () => {
    expect(
      platformInvoiceBootProblems({
        ownInvoicesRequired: false,
        production: true,
        einvoiceProviderAvailable: false,
      }),
    ).toEqual([]);
    expect(
      platformInvoiceBootProblems({
        ownInvoicesRequired: true,
        production: false,
        einvoiceProviderAvailable: false,
      }),
    ).toEqual([]);
  });

  it('a seller GSTIN that is set but invalid refuses everywhere', () => {
    process.env.PLATFORM_SELLER_GSTIN = '29AAACO1234A1Z3';
    expect(
      platformInvoiceBootProblems({
        ownInvoicesRequired: false,
        production: false,
        einvoiceProviderAvailable: false,
      }),
    ).toHaveLength(1);
  });

  it('e-invoicing enabled with no IRN provider refuses the boot (BE-INV-11)', () => {
    complete();
    process.env.PLATFORM_EINVOICE_ENABLED = 'true';
    expect(
      platformInvoiceBootProblems({
        ownInvoicesRequired: true,
        production: false,
        einvoiceProviderAvailable: false,
      }),
    ).toEqual([
      'PLATFORM_EINVOICE_ENABLED=true but no e-invoice (IRN) provider is configured',
    ]);
    expect(
      platformInvoiceBootProblems({
        ownInvoicesRequired: true,
        production: true,
        einvoiceProviderAvailable: true,
      }),
    ).toEqual([]);
  });
});
