/**
 * CQ-22 (R-22): the GSTIN box's example starts with the business's own state
 * code (a GSTIN's first two digits are the state), so a Maharashtra business
 * sees 27…, not a Karnataka 29…. No state chosen yet: the format's standard
 * dummy number.
 */
export function gstinPlaceholder(stateCode: string | null | undefined): string {
  const code = (stateCode ?? '').trim();
  return /^\d{2}$/.test(code) ? `${code}ABCDE1234F1Z5` : '22AAAAA0000A1Z5';
}
