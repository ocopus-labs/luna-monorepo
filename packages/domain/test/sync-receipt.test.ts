import { describe, expect, it } from 'vitest';
import {
  base64UrlEncode,
  syncReceiptSigningInput,
  utf8Encode,
  verifySyncReceipt,
  type OfflineGrantPublicKey,
} from '../src/index';

/** LAN-01: a till accepts the hub's answer only with the cloud's signed receipt. */

interface TestSubtle {
  generateKey(
    alg: { name: 'Ed25519' },
    extractable: boolean,
    usages: string[],
  ): Promise<{ publicKey: unknown; privateKey: unknown }>;
  exportKey(format: 'raw', key: unknown): Promise<ArrayBuffer>;
  sign(alg: { name: 'Ed25519' }, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
}
const subtle = (globalThis as unknown as { crypto: { subtle: TestSubtle } }).crypto.subtle;

describe('sync receipt', () => {
  const results = [
    { id: 'c1', outcome: 'applied', refs: { orderId: 'o1' } },
    { id: 'c2', outcome: 'replayed' },
  ];
  const opts = { businessId: 'b1', via: 'hub-1', commandIds: ['c1', 'c2'] };

  async function setup() {
    const { publicKey, privateKey } = await subtle.generateKey({ name: 'Ed25519' }, true, [
      'sign',
      'verify',
    ]);
    const x = base64UrlEncode(new Uint8Array(await subtle.exportKey('raw', publicKey)));
    const keys: OfflineGrantPublicKey[] = [
      { kid: 'k1', kty: 'OKP', crv: 'Ed25519', alg: 'EdDSA', x },
    ];
    const signed = async (bid = 'b1', via = 'hub-1', rs: unknown[] = results) => {
      const input = syncReceiptSigningInput({
        businessId: bid,
        via,
        results: rs,
      });
      const sig = new Uint8Array(
        await subtle.sign({ name: 'Ed25519' }, privateKey, utf8Encode(input)),
      );
      return {
        results: JSON.parse(JSON.stringify(rs)) as unknown[],
        cursor: 'x',
        receipt: { kid: 'k1', sig: base64UrlEncode(sig) },
      };
    };
    return { keys, signed };
  }

  it('verifies the cloud’s signature over the results', async () => {
    const { keys, signed } = await setup();
    // As it crossed the hub: re-parsed JSON.
    const wire = JSON.parse(JSON.stringify(await signed())) as unknown;
    expect(await verifySyncReceipt(wire, keys, opts)).toBe(true);
  });

  it('refuses a hub-made answer, an edited result, another hub or business, a missing command', async () => {
    const { keys, signed } = await setup();
    expect(await verifySyncReceipt({ results, cursor: 'x' }, keys, opts)).toBe(false);
    const edited = await signed();
    (edited.results[1] as { outcome: string }).outcome = 'applied';
    expect(await verifySyncReceipt(edited, keys, opts)).toBe(false);
    expect(await verifySyncReceipt(await signed('b1', 'hub-2'), keys, opts)).toBe(false);
    expect(await verifySyncReceipt(await signed('b2'), keys, opts)).toBe(false);
    expect(
      await verifySyncReceipt(await signed(), keys, {
        ...opts,
        commandIds: ['c1', 'c2', 'c3'],
      }),
    ).toBe(false);
    expect(await verifySyncReceipt(await signed(), [], opts)).toBe(false);
    expect(await verifySyncReceipt(null, keys, opts)).toBe(false);
  });
});
