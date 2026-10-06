import { ServiceUnavailableException } from '@nestjs/common';
import { resolveToolApprovalSecret } from './tool-approval-secret';

/**
 * The approval gate's guarantee rests entirely on this secret being present.
 *
 * The previous implementation passed `process.env.AI_TOOL_APPROVAL_SECRET ||
 * undefined` straight to the SDK, which accepts undefined and silently stops
 * signing — leaving a gate that looks identical in the UI but can be forged by
 * any client. `.env.example` ships the variable blank, so that was the default
 * state of a fresh install. These tests pin the fail-closed behaviour.
 */
describe('resolveToolApprovalSecret', () => {
  const VALID = 'a'.repeat(32);

  it('returns the secret when it is long enough', () => {
    expect(resolveToolApprovalSecret({ AI_TOOL_APPROVAL_SECRET: VALID })).toBe(
      VALID,
    );
  });

  it('throws when unset', () => {
    expect(() => resolveToolApprovalSecret({})).toThrow(
      ServiceUnavailableException,
    );
  });

  it('throws when blank, which is how .env.example ships it', () => {
    expect(() =>
      resolveToolApprovalSecret({ AI_TOOL_APPROVAL_SECRET: '' }),
    ).toThrow(ServiceUnavailableException);
  });

  it('throws on a secret short enough to brute-force', () => {
    expect(() =>
      resolveToolApprovalSecret({ AI_TOOL_APPROVAL_SECRET: 'too-short' }),
    ).toThrow(ServiceUnavailableException);
  });

  it('names the variable in the error, so the fix is obvious from the log', () => {
    expect(() => resolveToolApprovalSecret({})).toThrow(
      /AI_TOOL_APPROVAL_SECRET/,
    );
  });

  it('never returns undefined — the SDK would accept it and skip signing', () => {
    // Guards the specific regression: a falsy-to-undefined coercion here is
    // indistinguishable from correct operation until someone forges an approval.
    for (const value of [undefined, '', 'short']) {
      let returned: unknown = 'not-called';
      try {
        returned = resolveToolApprovalSecret({
          ...(value === undefined ? {} : { AI_TOOL_APPROVAL_SECRET: value }),
        });
      } catch {
        continue;
      }
      expect(returned).not.toBeUndefined();
    }
  });
});
