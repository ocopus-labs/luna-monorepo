<script lang="ts">
  import { fetchMaintenance, formatDateTime, safeReturnTo } from '@ocopus/client-core';
  import { Button, Icon } from '@ocopus/ui';
  import { untrack } from 'svelte';
  import { page } from '$app/state';
  import StatusScreen from '$lib/shell/StatusScreen.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * pa20 `/maintenance` (D17, FND-FR-26): what the platform says and when
   * it expects to be back. It checks the public status every 30 seconds
   * (longer after repeated checks) and offers the way back once it's over.
   * Only ever returns to a safe path.
   */
  let { data }: PageProps = $props();
  const returnTo = $derived(safeReturnTo(page.url.searchParams.get('returnTo')));
  const client = browserStaffClient();

  let status = $state(untrack(() => data.maintenance));
  let checking = $state(false);
  let delay = 30_000;

  async function check() {
    checking = true;
    try {
      status = await fetchMaintenance(client);
    } catch {
      // Still unreachable: keep the last answer.
    } finally {
      checking = false;
    }
  }

  $effect(() => {
    if (status && !status.on) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      timer = setTimeout(async () => {
        await check();
        delay = Math.min(delay * 1.5, 120_000);
        if (!status || status.on) tick();
      }, delay);
    };
    tick();
    return () => clearTimeout(timer);
  });

  const over = $derived(!!status && !status.on);
</script>

<svelte:head><title>{over ? 'We’re back' : 'Down for maintenance'}</title></svelte:head>

<StatusScreen
  icon={over ? 'check-circle' : 'maintenance'}
  title={over ? 'We’re back' : 'We’ll be right back'}
  message={over
    ? 'Maintenance is over. Pick up where you left off.'
    : (status?.message ??
      'We’re doing some maintenance. Your data is safe; please try again in a few minutes.')}
>
  {#if !over && status?.until}
    <p class="text-sm text-muted-foreground">
      Expected back around <span class="font-medium text-foreground tabular-nums"
        >{formatDateTime(status.until)}</span
      > (IST).
    </p>
  {/if}
  {#snippet actions()}
    {#if over}
      <Button href={returnTo}>Continue</Button>
    {:else}
      <Button variant="outline" loading={checking} onclick={check}
        ><Icon name="refresh" size={16} /> Check again</Button
      >
    {/if}
  {/snippet}
</StatusScreen>
