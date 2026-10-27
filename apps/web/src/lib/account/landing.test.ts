import { describe, expect, it } from 'vitest';
import type { BusinessSummary } from '@ocopus/client-core';
import { singleBusinessLanding } from './landing';

const biz = (over: Partial<BusinessSummary> = {}): BusinessSummary => ({
  id: 'b1',
  name: 'Trendz Andheri',
  slug: 'trendz-andheri',
  type: 'retail',
  status: 'active',
  ownerId: 'owner',
  role: 'staff',
  ...over,
});

describe('singleBusinessLanding (QA DSH-7)', () => {
  it('opens the one business a cashier or manager works at', () => {
    expect(singleBusinessLanding([biz()], [], 'cashier')?.slug).toBe('trendz-andheri');
  });

  it('keeps the list for an owner', () => {
    expect(singleBusinessLanding([biz()], [], 'owner')).toBeNull();
  });

  it('keeps the list with several businesses, none, or a brand', () => {
    expect(singleBusinessLanding([biz(), biz({ id: 'b2' })], [], 'cashier')).toBeNull();
    expect(singleBusinessLanding([], [], 'cashier')).toBeNull();
    expect(singleBusinessLanding([biz()], [{ slug: 'trendz' } as never], 'cashier')).toBeNull();
  });

  it('keeps the list when a read failed, the business is not active or the owner is unknown', () => {
    expect(singleBusinessLanding(null, [], 'cashier')).toBeNull();
    expect(singleBusinessLanding([biz()], null, 'cashier')).toBeNull();
    expect(singleBusinessLanding([biz({ status: 'suspended' })], [], 'cashier')).toBeNull();
    expect(singleBusinessLanding([biz({ ownerId: undefined })], [], 'cashier')).toBeNull();
  });
});
