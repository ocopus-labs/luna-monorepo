/**
 * The cloud's signed receipt for a batch relayed by the outlet hub (LAN-01,
 * offline-write-brief §10.8).
 *
 * A till that sends its outbox through the hub gets the cloud's answer back
 * through the hub. The TLS pin proves it talks to the designated hub, not
 * that the hub really forwarded the batch: a buggy or compromised hub could
 * answer "applied" for commands the cloud never saw, and the till would mark
 * them synced. So for a relayed batch the API signs the per-command results
 * with the offline grant key (Ed25519, the key the devices already pin for
 * grants), and the till accepts the hub's answer only when the receipt
 * verifies and covers every command it sent; otherwise it sends the same
 * bytes directly (the server dedupes by command id).
 */
import { base64UrlDecode, canonicalJson, utf8Encode } from './canonical';
import {
  webCryptoEd25519Verifier,
  type Ed25519Verifier,
  type OfflineGrantPublicKey,
} from './offline-grant';

export const SYNC_RECEIPT_TYPE = 'luna-sync-receipt+v1';

/** `receipt` on a relayed `POST …/sync/commands` answer. */
export interface SyncReceipt {
  /** The grant key that signed it. */
  kid: string;
  /** base64url Ed25519 signature over {@link syncReceiptSigningInput}. */
  sig: string;
}

/**
 * The signed bytes: the business, the relaying hub and the results exactly
 * as answered, canonical JSON (sorted keys), so both sides build them alike.
 */
export function syncReceiptSigningInput(input: {
  businessId: string;
  via: string;
  results: readonly unknown[];
}): string {
  return canonicalJson({
    typ: SYNC_RECEIPT_TYPE,
    bid: input.businessId,
    via: input.via,
    results: input.results,
  });
}

export interface VerifySyncReceiptOptions {
  businessId: string;
  /** The hub the till sent through. */
  via: string;
  /** Every command id the till sent: each must have a signed result. */
  commandIds: readonly string[];
  verifier?: Ed25519Verifier;
}

/**
 * True only when `body.receipt` is a valid signature by one of `keys` over
 * this business, this hub and `body.results`, and the results answer every
 * command in `commandIds`.
 */
export async function verifySyncReceipt(
  body: unknown,
  keys: readonly OfflineGrantPublicKey[],
  opts: VerifySyncReceiptOptions,
): Promise<boolean> {
  const b = body as {
    results?: unknown;
    receipt?: Partial<SyncReceipt>;
  } | null;
  const results = b?.results;
  const receipt = b?.receipt;
  if (!Array.isArray(results) || !receipt || typeof receipt.kid !== 'string') return false;
  if (typeof receipt.sig !== 'string') return false;
  const answered = new Set(
    results.map((r) => (r && typeof r === 'object' ? (r as { id?: unknown }).id : undefined)),
  );
  if (!opts.commandIds.every((id) => answered.has(id))) return false;
  const key = keys.find((k) => k.kid === receipt.kid && k.kty === 'OKP' && k.crv === 'Ed25519');
  const raw = key ? base64UrlDecode(key.x) : null;
  const sig = base64UrlDecode(receipt.sig);
  if (!raw || raw.length !== 32 || !sig || sig.length !== 64) return false;
  let input: string;
  try {
    input = syncReceiptSigningInput({
      businessId: opts.businessId,
      via: opts.via,
      results,
    });
  } catch {
    return false;
  }
  try {
    return await (opts.verifier ?? webCryptoEd25519Verifier)(raw, sig, utf8Encode(input));
  } catch {
    return false;
  }
}
