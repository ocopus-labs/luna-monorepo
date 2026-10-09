import { assertPiiKeysConsistent } from './pii-keys';

const ENC = 'a'.repeat(64);
const IDX = 'b'.repeat(32);

describe('assertPiiKeysConsistent', () => {
  it('passes with both keys or neither', () => {
    expect(() => assertPiiKeysConsistent({})).not.toThrow();
    expect(() =>
      assertPiiKeysConsistent({
        FIELD_ENCRYPTION_KEY: ENC,
        BLIND_INDEX_KEY: IDX,
      }),
    ).not.toThrow();
  });

  it.each(['development', 'test', 'production', undefined])(
    'fails with only one key (NODE_ENV=%s)',
    (NODE_ENV) => {
      expect(() =>
        assertPiiKeysConsistent({ NODE_ENV, FIELD_ENCRYPTION_KEY: ENC }),
      ).toThrow(/^PII_KEYS_INCOMPLETE: FIELD_ENCRYPTION_KEY is set/);
      expect(() =>
        assertPiiKeysConsistent({ NODE_ENV, BLIND_INDEX_KEY: IDX }),
      ).toThrow(/^PII_KEYS_INCOMPLETE: BLIND_INDEX_KEY is set/);
    },
  );

  it('treats an empty string as unset', () => {
    expect(() =>
      assertPiiKeysConsistent({
        FIELD_ENCRYPTION_KEY: ENC,
        BLIND_INDEX_KEY: '',
      }),
    ).toThrow(/^PII_KEYS_INCOMPLETE/);
  });

  it('never puts a key value in the message', () => {
    try {
      assertPiiKeysConsistent({ FIELD_ENCRYPTION_KEY: ENC });
      fail('expected a throw');
    } catch (err) {
      expect((err as Error).message).not.toContain(ENC);
    }
  });
});
