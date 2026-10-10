import { describe, expect, it, vi } from 'vitest';
import { campaignKeys, invalidateCampaigns, newAttemptKey } from '../src';

// Campaigns (customers-brief §12.1): per-query keys under one `campaigns`
// root, so any campaign or segment write invalidates them all; attempt keys
// fit the API's `SendCampaignDto` (8–100 of [A-Za-z0-9_-]).

describe('campaign query keys', () => {
  it('every key sits under the business’s campaigns root', () => {
    const root = campaignKeys.all('b1');
    for (const key of [
      campaignKeys.list('b1'),
      campaignKeys.detail('b1', 'c1'),
      campaignKeys.audience('b1', null),
      campaignKeys.audience('b1', 's1'),
      campaignKeys.settings('b1'),
      campaignKeys.segments('b1'),
      campaignKeys.segmentPreview('b1', '{}'),
    ]) {
      expect(key.slice(0, root.length)).toEqual([...root]);
    }
  });

  it('the audience key differs for all customers and for a segment', () => {
    expect(campaignKeys.audience('b1', null)).not.toEqual(campaignKeys.audience('b1', 's1'));
  });

  it('a write invalidates the whole campaigns root', async () => {
    const invalidateQueries = vi.fn().mockResolvedValue(undefined);
    await invalidateCampaigns({ invalidateQueries } as never, 'b1');
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ['biz', 'b1', 'campaigns'] });
  });

  it('attempt keys satisfy the send DTO', () => {
    const key = newAttemptKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]{8,100}$/);
    expect(newAttemptKey()).not.toBe(key);
  });
});
