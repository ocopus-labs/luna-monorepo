<script lang="ts">
  import type { HqUncoveredOutlet } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Outlets HQ leaves out of a report because they aren't on Enterprise
   * (RX-36): their names only, never a figure, so nobody reads a missing
   * outlet as a zero.
   */
  interface Props {
    outlets: readonly HqUncoveredOutlet[];
  }

  let { outlets }: Props = $props();
</script>

{#if outlets.length > 0}
  <section
    aria-labelledby="hq-not-covered"
    class="flex flex-col gap-2"
    data-testid="hq-not-covered"
  >
    <h2 id="hq-not-covered" class="text-sm font-medium text-foreground">
      {m.hq_not_covered_title()}
    </h2>
    <p class="text-sm text-muted-foreground">{m.hq_not_covered_body()}</p>
    <ul class="flex flex-col divide-y border-y">
      {#each outlets as outlet (outlet.businessId)}
        <li class="flex min-h-11 items-center justify-between gap-3 py-2 text-sm">
          <span class="truncate text-muted-foreground">{outlet.name}</span>
          <span class="shrink-0 text-xs text-muted-foreground">{m.hq_not_on_enterprise()}</span>
        </li>
      {/each}
    </ul>
  </section>
{/if}
