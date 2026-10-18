<script lang="ts">
  import { browserStorage, writeFlag } from '@ocopus/client-core';
  import { useNow } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { EmptyState, IconButton, Sheet, cn } from '@ocopus/ui';
  import { approvals } from '$lib/orders/approvals.svelte';
  import { useMedia } from '$lib/tables/media.svelte';
  import CallRow from './CallRow.svelte';
  import { serviceCalls } from './state.svelte';

  /**
   * The till's calls control (restroiq-gaps-brief §2, S3): a bell in the POS
   * header with the count of calls nobody has taken, opening a sheet of every
   * live call (a bottom drawer on phones and tablets, a side panel on a
   * desktop) with On my way / Done. Renders nothing for roles that can't see
   * calls or when the business doesn't take them.
   */
  const now = useNow(1000);
  const desk = useMedia('(min-width: 1024px) and (pointer: fine)');
  let open = $state(false);
  $effect(() => {
    serviceCalls.inlineSurface = true;
    return () => {
      serviceCalls.inlineSurface = false;
    };
  });
  $effect(() => {
    serviceCalls.listOpen = open;
    return () => {
      serviceCalls.listOpen = false;
    };
  });
  const count = $derived(serviceCalls.openCount);
  const calls = $derived(serviceCalls.calls);
  const storage = browserStorage();

  function toggleSound() {
    approvals.muted = !approvals.muted;
    writeFlag(storage, 'approvalMuted', approvals.muted);
  }
</script>

{#if serviceCalls.enabled}
  <span class="relative inline-flex">
    <IconButton
      label={count > 0
        ? m.calls_button_waiting({ count })
        : calls.length > 0
          ? m.calls_button_handled({ count: calls.length })
          : m.calls_table_calls()}
      icon="call-staff"
      size="touch"
      variant={count > 0 ? 'secondary' : 'ghost'}
      aria-haspopup="dialog"
      aria-expanded={open}
      onclick={() => (open = true)}
    />
    {#if count > 0}
      <span
        class="pointer-events-none absolute -top-0.5 -right-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-warning px-1.5 text-[0.6875rem] font-semibold text-warning-foreground tabular-nums ring-2 ring-canvas"
        aria-hidden="true">{count}</span
      >
    {/if}
  </span>

  <Sheet.Root bind:open>
    <Sheet.Content
      side={desk.matches ? 'right' : 'bottom'}
      class={cn(
        'flex flex-col gap-0 p-0',
        desk.matches ? 'w-[26rem] max-w-full' : 'max-h-[85dvh] rounded-t-[1.75rem]',
      )}
    >
      {#if !desk.matches}
        <div class="mx-auto mt-2 h-1.5 w-10 rounded-full bg-border" aria-hidden="true"></div>
      {/if}
      <Sheet.Header class="flex flex-row items-start justify-between gap-3 border-b px-5 pt-4 pb-3">
        <div class="flex flex-col gap-0.5">
          <Sheet.Title class="text-lg font-semibold">{m.calls_table_calls()}</Sheet.Title>
          <Sheet.Description class="text-[0.8125rem] text-muted-foreground">
            {count > 0
              ? m.calls_sheet_waiting({ count })
              : calls.length > 0
                ? m.calls_sheet_answered()
                : m.calls_sheet_hint()}
          </Sheet.Description>
        </div>
        <IconButton
          size="touch"
          label={approvals.muted ? m.calls_sound_on() : m.calls_sound_off()}
          icon={approvals.muted ? 'sound-off' : 'sound-on'}
          aria-pressed={approvals.muted}
          class={cn('mr-8', approvals.muted && 'text-muted-foreground')}
          onclick={toggleSound}
        />
      </Sheet.Header>
      <div class="min-h-0 flex-1 overflow-y-auto px-5 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {#if calls.length === 0}
          <EmptyState
            icon="call-staff"
            title={m.calls_empty_title()}
            description={m.calls_empty_body()}
            level={3}
            class="py-10"
          />
        {:else}
          <ul class="flex flex-col divide-y">
            {#each calls as call (call.id)}
              <CallRow {call} now={now.current} showTable touch />
            {/each}
          </ul>
        {/if}
      </div>
    </Sheet.Content>
  </Sheet.Root>
{/if}

