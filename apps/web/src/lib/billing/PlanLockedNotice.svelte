<script lang="ts">
  import { getFeatureBySlug } from '@ocopus/domain/browser';
  import { Button, Icon } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { featureLabel, tierLabel } from '$lib/settings/feature-labels';

  /**
   * "Not on your plan", one way everywhere (plans v2): the feature, the tier
   * that has it ("Inventory is on Growth"), what it does, and for an owner
   * the way to the business's plans. Everyone else is told to ask the owner;
   * nobody is sent to a page they can't act on.
   */
  interface Props {
    /** Registry slug (`inventory`, `full-analytics`). */
    feature: string;
    /** For the feature's label; defaults to the tenant path's type segment. */
    businessType?: string;
    /** The tenant base, `/restaurant/<slug>`. */
    tenant: string;
    /** Can change this business's plan (owners). */
    owner: boolean;
    /** A sentence about what the feature does, before the plan line. */
    body?: string;
    level?: 2 | 3;
  }

  let { feature, businessType, tenant, owner, body, level = 2 }: Props = $props();

  const type = $derived(businessType ?? tenant.split('/')[1] ?? 'restaurant');

  const def = $derived(getFeatureBySlug(feature));
  const label = $derived(featureLabel(feature, type));
  const tier = $derived(def ? tierLabel(def.minimumTier) : null);
  const title = $derived(
    tier
      ? m.billing_locked_on_tier({ feature: label, tier })
      : m.billing_locked_not_on_plan({ feature: label }),
  );
  const text = $derived(
    [
      body,
      owner
        ? m.billing_locked_compare()
        : tier
          ? m.billing_locked_ask_tier({ tier })
          : m.billing_locked_ask_upgrade(),
    ]
      .filter(Boolean)
      .join(' '),
  );
</script>

{#snippet seePlans()}
  <Button href="{tenant}/settings/billing" variant="outline">
    {m.billing_see_plans()}
    <Icon name="arrow-right" size={16} />
  </Button>
{/snippet}

<StateNotice icon="lock" {title} body={text} {level} actions={owner ? seePlans : undefined} />
