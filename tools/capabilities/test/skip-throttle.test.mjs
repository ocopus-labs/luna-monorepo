import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SKIP_ALL_IP_DECORATORS, skipsAllIpTiers } from '../src/skip-throttle.mjs';

const tiers = ['short', 'medium', 'long'];

test('@SkipIpThrottle() skips every per-IP tier', () => {
  assert.ok(SKIP_ALL_IP_DECORATORS.has('SkipIpThrottle'));
});

test('explicit { short, medium, long: true } skips every tier', () => {
  assert.equal(skipsAllIpTiers({ short: true, medium: true, long: true }, tiers), true);
});

test('bare @SkipThrottle() skips no named tier', () => {
  assert.equal(skipsAllIpTiers(undefined, tiers), false);
  assert.equal(skipsAllIpTiers({ default: true }, tiers), false);
});

test('a partial or false skip is not a full skip', () => {
  assert.equal(skipsAllIpTiers({ short: true, medium: true }, tiers), false);
  assert.equal(skipsAllIpTiers({ short: true, medium: true, long: false }, tiers), false);
  assert.equal(skipsAllIpTiers(true, tiers), false);
});

test('no configured tiers is an error, not a silent true', () => {
  assert.throws(() => skipsAllIpTiers({}, []));
});
