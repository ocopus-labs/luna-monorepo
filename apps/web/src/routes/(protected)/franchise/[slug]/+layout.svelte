<script lang="ts">
  import type { Snippet } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon } from '@ocopus/ui';
  import HqShell from '$lib/hq/HqShell.svelte';
  import StatusScreen from '$lib/shell/StatusScreen.svelte';
  import type { LayoutProps } from './$types';

  let { data, children }: LayoutProps & { children: Snippet } = $props();
</script>

{#if data.outcome === 'ok'}
  <HqShell brand={data.brand} brands={data.brands} user={data.user}>
    {@render children()}
  </HqShell>
{:else}
  <StatusScreen
    icon={data.outcome === 'inactive' ? 'suspend' : 'forbidden'}
    title={data.outcome === 'inactive'
      ? m.hq_inactive_title()
      : data.outcome === 'draft'
        ? m.hq_draft_title()
        : m.hq_denied_title()}
    message={data.outcome === 'inactive'
      ? m.hq_inactive_body()
      : data.outcome === 'draft'
        ? m.hq_draft_body()
        : m.hq_denied_body()}
  >
    {#snippet actions()}
      <Button href="/dashboard" variant="outline"
        ><Icon name="arrow-left" /> {m.shell_all_businesses()}</Button
      >
    {/snippet}
  </StatusScreen>
{/if}
