import { createHash } from 'crypto';

/**
 * Compute the IRN hash for an invoice, per the Indian e-invoicing derivation:
 *   SHA-256( supplierGSTIN | financialYear | docType | invoiceNumber )
 *
 * IMPORTANT: computing this hash does NOT produce a valid e-invoice. An IRN is
 * only legally meaningful once the government IRP registers it and returns an
 * acknowledgement number, signed invoice JSON, and signed QR code. This
 * function performs the derivation only — there is no IRP/GSP integration in
 * this codebase. Callers must treat the result as `simulated`, never as
 * `registered`. See `einvoice.service.ts#assertSimulationAllowed`.
 */
export function generateIrn(
  supplierGstin: string,
  financialYear: string,
  docType: string,
  invoiceNumber: string,
): string {
  const payload = [
    supplierGstin.trim().toUpperCase(),
    financialYear.trim(),
    docType.trim().toUpperCase(),
    invoiceNumber.trim(),
  ].join('|');

  return createHash('sha256').update(payload).digest('hex');
}
