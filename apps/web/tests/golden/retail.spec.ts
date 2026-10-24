import { test } from '@playwright/test';

// E2E-1 retail golden flow: NOT BUILT YET (foundations-plan §6).
//
// TODO(E2E-1 retail, after CAT-9 + ORD-4): a variant sale (size/colour from
// the relational catalog) → a return/exchange against that sale (ORD-4) →
// the e-invoice, against the real API like restaurant.spec.ts. Add the
// matching API golden (apps/api/test/golden-retail.e2e-spec.ts) to
// tools/golden/run-golden.sh and to the paths in .github/workflows/golden.yml.
// Then delete this placeholder.
test.fixme('retail: variant sale → return/exchange → e-invoice (after CAT-9 and ORD-4)', () => {});
