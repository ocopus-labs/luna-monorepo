<script lang="ts">
  import { getFeatureBySlug } from '@ocopus/domain/browser';
  import { PageEmpty } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { tierLabel } from '$lib/settings/feature-labels';
  import type { LoyaltyAccess, LoyaltyBlock, LoyaltyPage, LoyaltySection } from './access';

  /**
   * Why a Loyalty page can't open (UI-4e, on the shared `PageEmpty`; replaces
   * the three identical "Loyalty is turned off" notices and the plan notice).
   * Not on the plan: `locked`, with See plans for an owner. Switched off: a
   * first run with a hatched sketch of tiers, and Turn on for an owner.
   * The role can't see this page: `restricted` (the tabs still lead to what it can see).
   */
  interface Props {
    page: LoyaltyPage;
    access: LoyaltyAccess;
    block: LoyaltyBlock;
    section: LoyaltySection;
  }
  let { page: p, access, block, section }: Props = $props();

  const def = $derived(getFeatureBySlug('loyalty'));
  const tier = $derived(def ? tierLabel(def.minimumTier) : null);
  const owner = $derived(access.canEnableFeature);
  const SKETCH = [
    { w: 'w-20', points: 'w-10', members: 'w-16' },
    { w: 'w-16', points: 'w-14', members: 'w-12' },
    { w: 'w-24', points: 'w-16', members: 'w-8' },
  ];
  const restrictedTitle = $derived(
    section === 'overview'
      ? m.loyalty_overview_forbidden()
      : section === 'tiers'
        ? m.loyalty_tiers_forbidden()
        : m.loyalty_promo_forbidden(),
  );
  const restrictedBody = $derived(
    section === 'overview' && access.tiers
      ? m.loyalty_overview_forbidden_tiers()
      : m.loyalty_role_forbidden(),
  );
</script>

{#if block === 'plan'}
  <PageEmpty
    kind="locked"
    level={2}
    icon="loyalty"
    title={tier
      ? m.billing_locked_on_tier({ feature: m.loyalty_title(), tier })
      : m.billing_locked_not_on_plan({ feature: m.loyalty_title() })}
    description={[
      m.loyalty_plan_body(),
      owner
        ? m.billing_locked_compare()
        : tier
          ? m.billing_locked_ask_tier({ tier })
          : m.billing_locked_ask_upgrade(),
    ].join(' ')}
    action={owner ? { label: m.billing_see_plans(), href: `${p.tenant}/settings/billing` } : null}
  />
{:else if block === 'off'}
  <PageEmpty
    kind="first-run"
    level={2}
    icon="loyalty"
    title={m.loyalty_off_title()}
    description={owner ? m.mkt_u4_loyalty_off_owner() : m.mkt_u4_loyalty_off_ask()}
    action={owner
      ? { label: m.mkt_u4_loyalty_turn_on(), href: `${p.tenant}/settings/features` }
      : null}
  >
    {#snippet preview()}
      <div
        class="flex max-w-xl flex-col divide-y divide-dashed rounded-2xl border border-dashed"
        aria-hidden="true"
      >
        {#each SKETCH as row, i (i)}
          <div class="flex items-center gap-4 px-4 py-3">
            <span class="size-8 shrink-0 rounded-full hatch text-border"></span>
            <span class="h-3 {row.w} rounded hatch text-border"></span>
            <span class="ml-auto h-3 {row.points} rounded hatch text-border"></span>
            <span class="h-3 {row.members} rounded hatch text-border"></span>
          </div>
        {/each}
      </div>
    {/snippet}
  </PageEmpty>
{:else}
  <PageEmpty
    kind="restricted"
    level={2}
    title={restrictedTitle}
    description={restrictedBody}
  />
{/if}
