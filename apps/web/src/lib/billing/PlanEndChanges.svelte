<script lang="ts">
  import type { BusinessBilling, Plan } from '@ocopus/client-core';
  import { Icon } from '@ocopus/ui';
  import { planEndChanges } from './plan-end';
  import { m } from '@ocopus/i18n/messages';

  /**
   * "What changes on {date}" (CQ-28, RE-10): when a comp, trial or grant
   * ends, what the plan in use has that the plan it falls back to doesn't,
   * from the feature registry and worded for this business type. Renders
   * nothing when nothing ends or nothing changes.
   */
  interface Props {
    billing: BusinessBilling;
    plans: readonly Plan[] | null;
    businessType: string;
  }

  let { billing, plans, businessType }: Props = $props();

  const changes = $derived(plans ? planEndChanges(billing, plans, businessType) : null);
</script>

{#if changes}
  <section
    aria-labelledby="plan-end-title"
    class="flex flex-col gap-3 rounded-xl border bg-card p-5 text-card-foreground"
    data-testid="plan-end-changes"
  >
    <h2 id="plan-end-title" class="flex items-center gap-2 text-base font-semibold">
      <Icon name="date" size={20} class="shrink-0 text-muted-foreground" />
      {m.billing_end_title({ date: changes.date })}
    </h2>
    <p class="text-sm text-pretty text-muted-foreground">
      {m.billing_end_intro({ from: changes.from, to: changes.to })}
    </p>
    <ul class="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
      {#each changes.lines as line (line)}
        <li class="flex items-start gap-2">
          <Icon name="minus" size={16} class="mt-0.5 shrink-0 text-muted-foreground" />
          <span>{line}</span>
        </li>
      {/each}
    </ul>
  </section>
{/if}
