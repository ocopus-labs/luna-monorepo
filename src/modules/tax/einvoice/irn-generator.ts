import { createHash } from 'crypto';

/**
 * Generate an Invoice Reference Number (IRN) as per Indian e-invoicing standards.
 *
 * The IRN is a SHA-256 hash of a pipe-delimited string:
 *   supplierGSTIN | financialYear | docType | invoiceNumber
 *
 * In production, the NIC (National Informatics Centre) portal generates and
 * registers the IRN. This implementation generates the hash locally for
 * offline / pre-registration use.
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
