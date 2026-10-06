/**
 * Two-step verification helpers (PRD 01 AUTH-FR-17, -19). The QR code is
 * drawn locally from the `otpauth://` URI; nothing here is stored.
 */

export interface TotpKey {
  /** Base32 secret, as the authenticator app expects it. */
  readonly secret: string;
  readonly issuer: string | null;
  readonly account: string | null;
}

/** Read the secret, issuer and account from an `otpauth://totp/…` URI. */
export function parseTotpUri(uri: string): TotpKey | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.protocol !== 'otpauth:') return null;
  const secret = url.searchParams.get('secret');
  if (!secret) return null;
  const label = decodeURIComponent(url.pathname.replace(/^\/+/, '').replace(/^totp\//i, ''));
  const [labelIssuer, account] = label.includes(':') ? label.split(':', 2) : [null, label || null];
  return {
    secret: secret.toUpperCase(),
    issuer: url.searchParams.get('issuer') ?? labelIssuer ?? null,
    account: account ?? null,
  };
}

/** `JBSWY3DPEHPK3PXP` → `JBSW Y3DP EHPK 3PXP`, for reading aloud or typing. */
export function groupSecret(secret: string): string {
  return secret.replace(/\s+/g, '').replace(/(.{4})(?=.)/g, '$1 ');
}

/** The `.txt` a user downloads with their backup codes. */
export function backupCodesFile(input: {
  appName: string;
  email: string;
  codes: readonly string[];
  generatedOn: string;
}): string {
  return [
    `${input.appName} backup codes`,
    `Account: ${input.email}`,
    `Generated: ${input.generatedOn}`,
    '',
    'Each code works once. Keep them somewhere safe and offline.',
    'Generating new codes makes these stop working.',
    '',
    ...input.codes,
    '',
  ].join('\n');
}
