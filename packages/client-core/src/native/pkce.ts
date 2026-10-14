import { base64Url } from './stores';

/**
 * PKCE (RFC 7636, `S256`) for the native sign-in through the system browser
 * (TAURI-07 shared design, `@ocopus/domain` `native-auth.ts`). The verifier
 * stays in the app's memory; only its challenge goes to the API, and the
 * one-time code that comes back is useless without the verifier (and the
 * device key that started the flow).
 */
export interface PkcePair {
  verifier: string;
  challenge: string;
}

export async function createPkcePair(cryptoImpl: Crypto = globalThis.crypto): Promise<PkcePair> {
  const bytes = new Uint8Array(32);
  cryptoImpl.getRandomValues(bytes);
  const verifier = base64Url(bytes);
  return { verifier, challenge: await pkceChallenge(verifier, cryptoImpl) };
}

export async function pkceChallenge(
  verifier: string,
  cryptoImpl: Crypto = globalThis.crypto,
): Promise<string> {
  const digest = await cryptoImpl.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(digest);
}
