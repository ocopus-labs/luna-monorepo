import { describe, expect, it } from 'vitest';
import {
  billingDetailsBody,
  gstinStateMismatch,
  invoiceDocumentView,
  invoiceFilename,
  validateBillingDetailsForm,
  type BillingDetailsFormValues,
  type BillingInvoice,
} from '../src/billing';
import { invoiceKindLabel, supplyTypeLabel } from '../src/admin/invoices';

/** Our GST invoices on the web (Razorpay brief WEB-RZP-04/05). */
const blank: BillingDetailsFormValues = {
  legalName: '',
  gstin: '',
  stateCode: '',
  addressLine1: '',
  city: '',
  pincode: '',
};

describe('validateBillingDetailsForm (BE-INV-12)', () => {
  it('requires the state, even for a consumer (B2C)', () => {
    expect(validateBillingDetailsForm(blank)).toEqual({
      stateCode: 'Choose the state the business is registered in.',
    });
    expect(validateBillingDetailsForm({ ...blank, stateCode: '27' })).toEqual({});
  });

  it('names the GSTIN state when the chosen state differs', () => {
    expect(
      validateBillingDetailsForm({
        ...blank,
        gstin: '29AAACO1234A1Z2',
        stateCode: '27',
        addressLine1: '1 MG Road',
        city: 'Bengaluru',
      }),
    ).toEqual({ stateCode: 'Your GSTIN is registered in Karnataka; choose Karnataka.' });
    expect(gstinStateMismatch('07')).toBe('Your GSTIN is registered in Delhi; choose Delhi.');
  });

  it('with a GSTIN (B2B) asks for the address line and city', () => {
    expect(
      validateBillingDetailsForm({ ...blank, gstin: '29aaaco1234a1z2', stateCode: '29' }),
    ).toEqual({
      addressLine1: 'Enter the address on the GST registration. It goes on the tax invoice.',
      city: 'Enter the city on the GST registration.',
    });
  });

  it('checks the GSTIN shape and the pincode', () => {
    expect(
      validateBillingDetailsForm({ ...blank, gstin: '29AAA', stateCode: '29', pincode: '0123' }),
    ).toMatchObject({
      gstin: 'A GSTIN is 15 characters, like 27AAPFU0939F1ZV.',
      pincode: 'A pincode is six digits.',
    });
  });

  it('builds the PUT body: trimmed, upper-case GSTIN, blanks as null', () => {
    expect(
      billingDetailsBody({
        legalName: ' Masala LLP ',
        gstin: '29aaaco1234a1z2 ',
        stateCode: '29',
        addressLine1: ' 1 MG Road ',
        city: '',
        pincode: '560001',
      }),
    ).toEqual({
      legalName: 'Masala LLP',
      gstin: '29AAACO1234A1Z2',
      stateCode: '29',
      addressLine1: '1 MG Road',
      city: null,
      pincode: '560001',
    });
  });
});

describe('invoice rows (WEB-RZP-04)', () => {
  const base = {
    id: 'p1',
    status: 'succeeded',
    paidAt: '2026-10-12T06:00:00Z',
    createdAt: '2026-10-12T06:00:00Z',
    amountPaise: 82_482,
    taxPaise: 12_582,
    refundedPaise: 0,
    currency: 'INR',
    issuer: 'ocopus',
    invoiceUrl: null,
    document: null,
    creditNotes: [],
  } as unknown as BillingInvoice;
  const doc = {
    id: 'inv-1',
    kind: 'invoice',
    number: 'OC/26-27/000001',
    issuedAt: '2026-10-12T06:00:00Z',
    supplyFrom: null,
    supplyTo: null,
    description: 'ocopus Growth plan, monthly',
    taxablePaise: 69_900,
    taxPaise: 12_582,
    totalPaise: 82_482,
    currency: 'INR',
  } as const;

  it('ours with a document, Dodo with a link, ours still being prepared, or nothing', () => {
    expect(invoiceDocumentView({ ...base, document: doc } as BillingInvoice)).toEqual({
      kind: 'ocopus',
      document: doc,
    });
    expect(
      invoiceDocumentView({ ...base, issuer: 'dodo', invoiceUrl: 'https://dodo.test/i' }),
    ).toEqual({ kind: 'dodo', url: 'https://dodo.test/i' });
    expect(invoiceDocumentView(base)).toEqual({ kind: 'pending' });
    expect(invoiceDocumentView({ ...base, status: 'failed' })).toEqual({ kind: 'none' });
    expect(invoiceDocumentView({ ...base, issuer: 'dodo' })).toEqual({ kind: 'none' });
  });

  it('names the PDF as the API does', () => {
    expect(invoiceFilename('OC/26-27/000123')).toBe('OC-26-27-000123.pdf');
    expect(invoiceFilename('OCCN/26-27/00012')).toBe('OCCN-26-27-00012.pdf');
  });

  it('labels kinds and supply types for the admin list', () => {
    expect(invoiceKindLabel('credit_note')).toBe('Credit note');
    expect(invoiceKindLabel('invoice')).toBe('Tax invoice');
    expect(supplyTypeLabel('inter')).toBe('Inter-state · IGST');
  });
});
