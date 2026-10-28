/**
 * Spies for `src/lib/franchise`'s `hqScope` and `recordFranchiseAudit`,
 * shared by the brand supplier specs and their fake
 * (`fake-brand-supplier-env.ts`). In a spec:
 *
 *   jest.mock('src/lib/franchise', () =>
 *     jest.requireActual('../../../test/helpers/franchise-scope-mock')
 *       .franchiseModuleMock(),
 *   );
 *
 * Everything else in `src/lib/franchise` stays real.
 */

export const hqScope = jest.fn<Promise<unknown>, unknown[]>();

export const recordFranchiseAudit = jest.fn<Promise<void>, unknown[]>(() =>
  Promise.resolve(),
);

export function franchiseModuleMock(): object {
  return {
    ...jest.requireActual<object>('src/lib/franchise'),
    hqScope: (...a: unknown[]) => hqScope(...a),
    recordFranchiseAudit: (...a: unknown[]) => recordFranchiseAudit(...a),
  };
}
