<script lang="ts">
  import { formatClockTime } from '@ocopus/client-core';
  import { useNow } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon } from '@ocopus/ui';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import CallRow from './CallRow.svelte';
  import { serviceCalls } from './state.svelte';

  /**
   * The table panel's calls block (restroiq-gaps-brief §2, S2): the table's
   * live calls on top with On my way / Done, and for managers "Mute calls
   * 30 min" (or the mute in force and Unmute). Nothing at all when the table
   * has no call and isn't muted.
   */
  interface Props {
    tableId: string;
    tableName: string;
    timezone: string;
  }
  let { tableId, tableName, timezone }: Props = $props();
  // The floor ticks once a minute; call timers tick every second.
  const clock = useNow(1000);
  const now = $derived(clock.current);

  const calls = $derived(serviceCalls.forTable(tableId));
  const mutedUntil = $derived.by(() => {
    const until = serviceCalls.mutedUntil(tableId);
    return until && Date.parse(until) > now ? until : null;
  });
  const busy = $derived(serviceCalls.busy === `table:${tableId}`);
  // This table's calls are on screen here: its floating card steps aside.
  $effect(() => {
    serviceCalls.focusTableId = tableId;
    return () => {
      if (serviceCalls.focusTableId === tableId) serviceCalls.focusTableId = null;
    };
  });
</script>

{#if serviceCalls.enabled && (calls.length > 0 || mutedUntil)}
  <section
    class="flex flex-col border-b px-5 pt-3 pb-2"
    aria-label={m.calls_from_table({ table: tableName })}
  >
    {#if calls.length > 0}
      <h3 class="flex items-center gap-1.5 text-[0.8125rem] font-medium text-muted-foreground">
        <Icon name="call-staff" size={16} />
        {m.calls_guest_calls({ count: calls.length })}
      </h3>
      <ul class="flex flex-col divide-y">
        {#each calls as call (call.id)}
          <CallRow {call} {now} />
        {/each}
      </ul>
    {/if}
    {#if mutedUntil}
      <div class="flex min-h-12 items-center gap-3 py-2">
        <Icon name="bell-off" size={20} class="shrink-0 text-muted-foreground" />
        <p class="flex-1 text-[0.875rem] text-muted-foreground">
          <RichText text={m.calls_muted_until({ time: slot('time') })}
            >{#snippet part()}<span class="font-medium text-foreground tabular-nums"
                >{formatClockTime(mutedUntil!, { timeZone: timezone })}</span
              >{/snippet}</RichText
          >
        </p>
        {#if serviceCalls.access.manage}
          <Button
            variant="ghost"
            loading={busy}
            disabled={serviceCalls.busy !== null}
            onclick={() => serviceCalls.unmute(tableId)}>{m.calls_unmute()}</Button
          >
        {/if}
      </div>
    {:else if serviceCalls.access.manage}
      <Button
        variant="ghost"
        class="-ml-3 self-start text-muted-foreground"
        loading={busy}
        disabled={serviceCalls.busy !== null}
        onclick={() => serviceCalls.mute(tableId)}
      >
        <Icon name="bell-off" size={16} />
        {m.calls_mute_30()}
      </Button>
    {/if}
  </section>
{/if}
