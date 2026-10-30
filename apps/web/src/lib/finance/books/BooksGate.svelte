<script lang="ts">
  import { getFeatureBySlug } from '@ocopus/domain/browser';
  import { PageEmpty } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { tierLabel } from '$lib/settings/feature-labels';
  import type { BooksAccess, FinancePage } from '../access';

  /**
   * Why Books can't open (UI-4c, on the shared `PageEmpty`; replaces the
   * plan notice and state notices of the old BooksShell): not on the plan,
   * switched off, not offered for this kind of business, or not in the
   * caller's role.
   */
  interface Props {
    page: FinancePage;
    access: BooksAccess;
  }
  let { page: p, access }: Props = $props();

  const def = $derived(getFeatureBySlug('accounting-ledgers'));
  const tier = $derived(def ? tierLabel(def.minimumTier) : null);
  const owner = $derived(access.canEnableFeature);
</script>

{#if access.reason === 'plan'}
  <PageEmpty
    kind="locked"
    level={2}
    icon="books"
    title={tier
      ? m.billing_locked_on_tier({ feature: m.finance_books_title(), tier })
      : m.billing_locked_not_on_plan({ feature: m.finance_books_title() })}
    description={[
      m.finance_books_plan_body(),
      owner
        ? m.billing_locked_compare()
        : tier
          ? m.billing_locked_ask_tier({ tier })
          : m.billing_locked_ask_upgrade(),
    ].join(' ')}
    action={owner ? { label: m.billing_see_plans(), href: `${p.tenant}/settings/billing` } : null}
  />
{:else if access.reason === 'feature_disabled'}
  <PageEmpty
    kind="locked"
    level={2}
    icon="books"
    title={m.finance_books_off_title()}
    description={owner ? m.finance_books_off_body_owner() : m.finance_books_off_body()}
    action={owner
      ? { label: m.finance_open_features(), href: `${p.tenant}/settings/features` }
      : null}
  />
{:else if access.reason === 'feature_unavailable_for_type'}
  <PageEmpty
    kind="locked"
    level={2}
    icon="books"
    title={m.finance_books_unavailable_title()}
    description={m.finance_books_unavailable_body()}
  />
{:else}
  <PageEmpty
    kind="restricted"
    level={2}
    title={m.finance_books_forbidden()}
    description={m.finance_ask_owner_access()}
  />
{/if}
