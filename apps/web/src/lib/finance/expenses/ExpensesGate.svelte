<script lang="ts">
  import { PageEmpty } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import type { ExpensesAccess, FinancePage } from '../access';

  /**
   * Why an expenses screen can't open (UI-4c, on the shared `PageEmpty`):
   * switched off (an owner opens Settings › Features), not for this role,
   * or (Month, Range) business totals the role doesn't see. Replaces the
   * `StateNotice` states of the old `ExpensesShell`.
   */
  interface Props {
    page: FinancePage;
    access: ExpensesAccess;
    /** Month and Range need the totals. */
    totals?: boolean;
  }
  let { page: p, access, totals = false }: Props = $props();
</script>

{#if !access.read && access.reason === 'feature_disabled'}
  <PageEmpty
    kind="locked"
    title={m.finance_expenses_off_title()}
    description={access.canEnableFeature
      ? m.finance_expenses_off_body_owner()
      : m.finance_expenses_off_body()}
    action={access.canEnableFeature
      ? { label: m.finance_open_features(), href: `${p.tenant}/settings/features` }
      : null}
  />
{:else if !access.read}
  <PageEmpty
    kind="restricted"
    title={m.finance_expenses_forbidden()}
    description={m.finance_ask_owner_access()}
  />
{:else if totals && !access.summary}
  <PageEmpty
    kind="restricted"
    title={m.finance_expenses_totals_forbidden()}
    description={m.finance_expenses_totals_forbidden_body()}
    action={{ label: m.finance_open_your_expenses(), href: `${p.tenant}/expenses` }}
  />
{/if}
