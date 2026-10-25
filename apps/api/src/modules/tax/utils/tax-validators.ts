import { checkGstin, type GstinProblem } from '@ocopus/domain';
import type { TaxRegime } from '../interfaces';

export interface ValidationResult {
  valid: boolean;
  error?: string;
}

/** Format, state code and GSTN checksum (`@ocopus/domain` `checkGstin`, RX-23). */
function validateGSTIN(gstin: string): ValidationResult {
  const check = checkGstin(gstin);
  // Strict on the exact string: callers normalise before saving
  // (`normalizeGstin`), so a lower-case or spaced value here is not stored.
  if (check.valid === false) {
    return { valid: false, error: GSTIN_ERRORS[check.problem] };
  }
  return check.gstin === gstin
    ? { valid: true }
    : { valid: false, error: GSTIN_ERRORS.format };
}

const GSTIN_ERRORS: Record<GstinProblem, string> = {
  required: 'GSTIN is required',
  format: 'Invalid GSTIN format. Expected: 22AAAAA0000A1Z5',
  state: 'Invalid state code in GSTIN',
  checksum: 'Invalid GSTIN checksum',
};

function validateVATNumber(vatNumber: string): ValidationResult {
  if (!vatNumber) {
    return { valid: false, error: 'VAT number is required' };
  }

  // Basic EU VAT format: 2-letter country code + 2-12 alphanumeric characters
  const pattern = /^[A-Z]{2}[0-9A-Z+*.]{2,12}$/;
  if (!pattern.test(vatNumber)) {
    return {
      valid: false,
      error:
        'Invalid VAT number format. Expected: XX followed by 2-12 characters',
    };
  }

  return { valid: true };
}

function validateUKVATNumber(vatNumber: string): ValidationResult {
  if (!vatNumber) {
    return { valid: false, error: 'VAT number is required' };
  }

  const pattern = /^GB[0-9]{9}$|^GB[0-9]{12}$|^GBGD[0-9]{3}$|^GBHA[0-9]{3}$/;
  if (!pattern.test(vatNumber)) {
    return {
      valid: false,
      error: 'Invalid UK VAT number. Expected: GB followed by 9 or 12 digits',
    };
  }

  return { valid: true };
}

function validateEIN(ein: string): ValidationResult {
  if (!ein) {
    return { valid: false, error: 'Tax ID (EIN) is required' };
  }

  const pattern = /^[0-9]{2}-[0-9]{7}$/;
  if (!pattern.test(ein)) {
    return { valid: false, error: 'Invalid EIN format. Expected: XX-XXXXXXX' };
  }

  return { valid: true };
}

function validateCustomTaxId(taxId: string): ValidationResult {
  if (!taxId) {
    return { valid: false, error: 'Tax ID is required' };
  }

  if (taxId.length < 2 || taxId.length > 50) {
    return {
      valid: false,
      error: 'Tax ID must be between 2 and 50 characters',
    };
  }

  return { valid: true };
}

const VALIDATORS: Record<TaxRegime, (id: string) => ValidationResult> = {
  gst_india: validateGSTIN,
  vat_eu: validateVATNumber,
  vat_uk: validateUKVATNumber,
  sales_tax_us: validateEIN,
  custom: validateCustomTaxId,
};

export function validateRegistrationNumber(
  regime: TaxRegime,
  registrationNumber: string,
): ValidationResult {
  const validator = VALIDATORS[regime];
  if (!validator) {
    return { valid: false, error: `Unknown tax regime: ${regime}` };
  }
  return validator(registrationNumber);
}

export function validateTaxCode(
  taxCode: string,
  pattern?: string,
): ValidationResult {
  if (!taxCode) {
    return { valid: true }; // Tax code is optional
  }

  if (pattern) {
    const regex = new RegExp(pattern);
    if (!regex.test(taxCode)) {
      return { valid: false, error: `Invalid tax code format` };
    }
  }

  return { valid: true };
}
