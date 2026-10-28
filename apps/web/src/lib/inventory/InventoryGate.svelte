<script lang="ts">
  import { getFeatureBySlug } from '@ocopus/domain/browser';
  import { PageEmpty } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';
  import { featureLabel, tierLabel } from '$lib/settings/feature-labels';
  import type { InventoryPage } from './access';

  /**
   * Why a Stock page can't open (UI-4b), on the shared `PageEmpty`:
   * - `plan`: not on the plan ("Stock is on Growth"), what it does, and
   *   *See plans* for an owner (everyone else is told who can change it);
   * - `feature`: switched off: an owner opens Settings › Features;
   * - `forbidden`: the role doesn't include it (restricted, no action).
   * Replaces `PlanLockedNotice` + `StateNotice` on these pages.
   */
  interface Props {
    page: InventoryPage;
    reason: string | null;
    /** Registry slug of the feature that gates the page. */
    feature?: string;
    /** May change the plan or the features (owners). */
    owner: boolean;
    /** What the feature does, in the person's words (plan state). */
    body?: string;
    /** Restricted state: who can see it. */
    forbiddenTitle?: string;
    forbiddenBody?: string;
  }

  let {
    page,
    reason,
    feature = 'inventory',
    owner,
    body,
    forbiddenTitle,
    forbiddenBody,
  }: Props = $props();

  const vertical = $derived(businessVertical());
  const type = $derived(page.businessType ?? page.tenant.split('/')[1] ?? 'restaurant');
  const label = $derived(featureLabel(feature, type));
  const def = $derived(getFeatureBySlug(feature));
  const tier = $derived(def ? tierLabel(def.minimumTier) : null);
  const kind = $derived(
    reason === 'plan'
      ? 'plan'
      : reason === 'feature_disabled' || reason === 'feature_unavailable_for_type'
        ? 'feature'
        : 'forbidden',
  );
</script>

{#if kind === 'plan'}
  <PageEmpty
    kind="locked"
    title={tier
      ? m.billing_locked_on_tier({ feature: label, tier })
      : m.billing_locked_not_on_plan({ feature: label })}
    description={[
      body ?? m.inv_ui_does({ vertical }),
      owner
        ? m.billing_locked_compare()
        : tier
          ? m.billing_locked_ask_tier({ tier })
          : m.billing_locked_ask_upgrade(),
    ].join(' ')}
    action={owner ? { label: m.billing_see_plans(), href: `${page.tenant}/settings/billing` } : null}
  />
{:else if kind === 'feature'}
  <PageEmpty
    kind="locked"
    title={m.inv_ui_off_title({ feature: label })}
    description={owner
      ? m.inv_ui_off_body_owner({ vertical, feature: label })
      : m.inv_ui_off_body({ feature: label })}
    action={owner ? { label: m.inv_open_features(), href: `${page.tenant}/settings/features` } : null}
  />
{:else}
  <PageEmpty
    kind="restricted"
    title={forbiddenTitle ?? m.inv_ui_forbidden_title({ feature: label })}
    description={forbiddenBody ?? m.inv_forbidden_body({ business: page.businessName })}
  />
{/if}
