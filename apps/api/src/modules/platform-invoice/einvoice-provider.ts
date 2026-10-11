/**
 * E-invoicing (IRN) seam (Razorpay brief §8.6, BE-INV-11, D13). There is no
 * implementation: we are below the ₹5 crore AATO threshold at launch, so
 * every invoice is `not_required`. When D13 triggers, a GSP-backed provider
 * is bound to `EINVOICE_PROVIDER`; until then `PLATFORM_EINVOICE_ENABLED=true`
 * refuses the boot rather than pretend.
 *
 * The data an IRP document needs is already on each invoice: seller and
 * buyer state codes, the pincode, SAC, unit `OTH`, quantity 1 and the
 * per-head amounts.
 */
export const EINVOICE_PROVIDER = Symbol('EINVOICE_PROVIDER');

export interface EinvoiceDocument {
  kind: 'invoice' | 'credit_note';
  number: string;
  issuedAt: Date;
  sellerGstin: string;
  buyerGstin: string;
  placeOfSupplyState: string;
  sac: string;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  rateBp: number;
}

export interface EinvoiceRegistration {
  irn: string;
  ackNo: string;
  ackDate: Date;
  signedQr: string;
}

export interface EinvoiceProvider {
  register(doc: EinvoiceDocument): Promise<EinvoiceRegistration>;
}

/** B2C is never e-invoiced; B2B only once enabled (and a provider exists). */
export function initialEinvoiceStatus(
  enabled: boolean,
  b2b: boolean,
): 'not_required' | 'pending' {
  return enabled && b2b ? 'pending' : 'not_required';
}
