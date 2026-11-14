import { describe, expect, it } from 'vitest';
import { getDefaultFeatures } from '@ocopus/domain/browser';
import { createOutletHref, deriveSteps, previewSteps, resumeSummary, visibleSteps } from '../src';

/**
 * ML-3: a warehouse is set up from HQ › Outlets with its own step set:
 * essentials, features, tax (the payment step, tax only) and launch. It
 * keeps `menu` (stock links are per brand variant) but never gets the
 * catalog or tables step, and nothing a store sees changes.
 */
describe('warehouse setup steps (ML-3)', () => {
  const warehouseFeatures = getDefaultFeatures('retail', 'warehouse');

  it('a new retail warehouse keeps menu but has no catalog or tables step', () => {
    expect(warehouseFeatures).toContain('menu');
    expect(visibleSteps(warehouseFeatures, 'warehouse')).toEqual([
      'essentials',
      'features',
      'payment',
      'launch',
    ]);
    // Even a stray tables toggle never brings the step back.
    expect(visibleSteps([...warehouseFeatures, 'tables'], 'warehouse')).not.toContain('tables');
  });

  it('a store is unchanged, with or without an explicit kind', () => {
    const store = ['pos', 'orders', 'customers', 'tables', 'menu'];
    expect(visibleSteps(store, 'store')).toEqual(visibleSteps(store));
    expect(visibleSteps(store, 'store')).toEqual([
      'essentials',
      'features',
      'catalog',
      'tables',
      'payment',
      'launch',
    ]);
  });

  it('previews the warehouse steps before the business exists', () => {
    expect(previewSteps('restaurant', 'warehouse')).toEqual([
      'essentials',
      'features',
      'payment',
      'launch',
    ]);
    expect(previewSteps('restaurant')).toContain('tables');
  });

  it('names the payment step "Tax" for a warehouse only', () => {
    const steps = deriveSteps(
      { currentStepId: 'payment', furthestStepId: 'payment' },
      visibleSteps(warehouseFeatures, 'warehouse'),
      null,
      'warehouse',
    );
    expect(steps.map((s) => s.label)).toEqual(['Essentials', 'Features', 'Tax', 'Review & launch']);
    const storeSteps = deriveSteps({ currentStepId: 'payment' }, ['payment']);
    expect(storeSteps[0]?.label).toBe('Payments & tax');
  });

  it('the resume card counts the warehouse steps', () => {
    const summary = resumeSummary(
      { currentStepId: 'payment', furthestStepId: 'payment', selectedFeatures: warehouseFeatures },
      null,
      'warehouse',
    );
    expect(summary.progress?.label).toBe('2 of 4 steps done');
    expect(summary.currentLabel).toBe('Tax');
  });

  it('HQ opens the wizard in warehouse mode through the franchise path', () => {
    expect(createOutletHref('f 1')).toBe('/business/setup?franchise=f%201');
    expect(createOutletHref('f 1', 'warehouse')).toBe(
      '/business/setup?franchise=f%201&kind=warehouse',
    );
  });
});
