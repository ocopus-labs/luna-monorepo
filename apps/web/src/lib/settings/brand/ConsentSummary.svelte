<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Icon } from '@ocopus/ui';
  import { hqNeverSeesLabels, hqSeesLabels } from './labels';

  /**
   * RX-35 (franchise-plan §2.2 step 3): exactly what a brand HQ will read at
   * this outlet, from the moment it joins, and what it never gets. Shown
   * before every join and transfer acceptance.
   */
  interface Props {
    sees: readonly string[];
    neverSees: readonly string[];
  }
  let { sees, neverSees }: Props = $props();
  const seen = $derived(hqSeesLabels(sees));
  const never = $derived(hqNeverSeesLabels(neverSees));
</script>

<div class="grid gap-6 sm:grid-cols-2">
  <div class="flex flex-col gap-2">
    <h3 class="text-sm font-medium text-foreground">{m.settings_brand_sees_title()}</h3>
    <ul class="flex flex-col gap-2">
      {#each seen as line (line)}
        <li class="flex items-start gap-2 text-sm leading-6 text-foreground">
          <Icon name="check" size={16} class="mt-1 shrink-0 text-success" />
          <span>{line}</span>
        </li>
      {/each}
    </ul>
  </div>
  <div class="flex flex-col gap-2">
    <h3 class="text-sm font-medium text-foreground">{m.settings_brand_never_title()}</h3>
    <ul class="flex flex-col gap-2">
      {#each never as line (line)}
        <li class="flex items-start gap-2 text-sm leading-6 text-muted-foreground">
          <Icon name="close" size={16} class="mt-1 shrink-0" />
          <span>{line}</span>
        </li>
      {/each}
    </ul>
  </div>
</div>
