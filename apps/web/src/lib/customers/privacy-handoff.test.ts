import { describe, expect, it } from 'vitest';
import { customersHrefForRequest, handoffRequestId, readPrivacyHandoff } from './privacy-handoff';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('privacy request → Customers hand-off', () => {
  it('links access and erasure requests with their id, others plainly', () => {
    expect(customersHrefForRequest('/r/chai', { id: ID, kind: 'access' })).toBe(
      `/r/chai/customers?dsr=${ID}&dsrKind=access`,
    );
    expect(customersHrefForRequest('/r/chai', { id: ID, kind: 'erasure' })).toBe(
      `/r/chai/customers?dsr=${ID}&dsrKind=erasure`,
    );
    expect(customersHrefForRequest('/r/chai', { id: ID, kind: 'correction' })).toBe(
      '/r/chai/customers',
    );
    expect(customersHrefForRequest('/r/chai', { id: 'nope', kind: 'access' })).toBe(
      '/r/chai/customers',
    );
  });

  it('reads the hand-off back and ignores a malformed one', () => {
    const round = new URL(
      `https://x.test${customersHrefForRequest('/r/chai', { id: ID, kind: 'erasure' })}`,
    );
    expect(readPrivacyHandoff(round.searchParams)).toEqual({ id: ID, kind: 'erasure' });
    expect(readPrivacyHandoff(new URLSearchParams(`dsr=${ID}&dsrKind=grievance`))).toBeNull();
    expect(readPrivacyHandoff(new URLSearchParams('dsr=1&dsrKind=access'))).toBeNull();
    expect(readPrivacyHandoff(new URLSearchParams())).toBeNull();
  });

  it('sends the id only with the action that answers the request', () => {
    const access = { id: ID, kind: 'access' as const };
    expect(handoffRequestId(access, 'access')).toBe(ID);
    expect(handoffRequestId(access, 'erasure')).toBeUndefined();
    expect(handoffRequestId(null, 'access')).toBeUndefined();
  });
});
