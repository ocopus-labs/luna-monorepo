import { needsGstRateReview, gstIndiaRateChoices } from '@ocopus/domain';
import { REGIME_CONFIGS } from './regime-config';

describe('India GST regime config (CQ-18, GST 2.0 from 22 Sep 2025)', () => {
  const gst = REGIME_CONFIGS.gst_india;

  it('offers only the rates in force: Nil, 0.25, 1.5, 3, 5, 18, 40', () => {
    expect(gst.standardRates).toEqual([0, 0.25, 1.5, 3, 5, 18, 40]);
  });

  it('no longer offers the removed 12% and 28% slabs, as a rate or a category', () => {
    expect(gst.standardRates).not.toContain(12);
    expect(gst.standardRates).not.toContain(28);
    const rates = gst.categories.map((c) => c.rate);
    expect(rates).not.toContain(12);
    expect(rates).not.toContain(28);
    expect(gst.categories.map((c) => c.id)).not.toEqual(
      expect.arrayContaining(['standard_12']),
    );
    expect(gst.categories.map((c) => c.id)).not.toContain('luxury_28');
  });

  it('every fixed-rate category sits on a current rate', () => {
    for (const c of gst.categories.filter((c) => c.rate >= 0)) {
      expect(gst.standardRates).toContain(c.rate);
    }
  });

  it('keeps a legacy 12% or 28% readable: flagged for review, never swapped', () => {
    expect(needsGstRateReview(12)).toBe(true);
    expect(needsGstRateReview('28')).toBe(true);
    expect(needsGstRateReview(18)).toBe(false);
    expect(needsGstRateReview('')).toBe(false);
    const choices = gstIndiaRateChoices(12);
    expect(choices.find((c) => c.rate === 12)).toEqual({
      rate: 12,
      retired: true,
    });
    expect(choices.map((c) => c.rate)).toEqual([
      0, 0.25, 1.5, 3, 5, 12, 18, 40,
    ]);
    expect(gstIndiaRateChoices(18).some((c) => c.retired)).toBe(false);
  });
});
