<script lang="ts">
  import type { ServiceCall } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Button, DropdownMenu, Icon, IconButton, cn } from '@ocopus/ui';
  import {
    CALL_ICONS,
    callAgeSeconds,
    callIsLate,
    callLabel,
    formatCallAge,
    serviceCalls,
    spokenCallAge,
  } from './state.svelte';

  /**
   * One guest call as a row (S2 table panel, S3 POS sheet): the type icon,
   * "T4 · Bring the bill", how long it has waited (warning after 2 min) or
   * who is on the way, and the one next action: On my way, then Done.
   * Managers get "Mark as prank" behind the overflow.
   */
  interface Props {
    call: ServiceCall;
    now: number;
    /** Lead with the table ("T4 · Water"): lists across tables. */
    showTable?: boolean;
    /** 48 px targets on the till. */
    touch?: boolean;
  }

  let { call, now, showTable = false, touch = false }: Props = $props();

  const age = $derived(callAgeSeconds(call, now, serviceCalls.skewMs));
  const late = $derived(callIsLate(call, now, serviceCalls.skewMs));
  const ackAge = $derived(
    call.acknowledgedAt
      ? callAgeSeconds({ createdAt: call.acknowledgedAt }, now, serviceCalls.skewMs)
      : 0,
  );
  const mine = $derived(!!call.ackById && call.ackById === serviceCalls.userId);
  const busy = $derived(serviceCalls.busy === call.id);
  const title = $derived(`${showTable ? `${call.tableLabel} · ` : ''}${callLabel(call.type)}`);
  const size = $derived(touch ? ('touch' as const) : ('md' as const));
</script>

<li class={cn('flex items-center gap-3 py-3', touch ? 'min-h-[4.5rem]' : 'min-h-16')}>
  <span
    class={cn(
      'flex size-10 shrink-0 items-center justify-center rounded-full',
      call.status === 'acknowledged'
        ? 'bg-muted text-muted-foreground'
        : late
          ? 'bg-warning-soft text-warning-soft-foreground'
          : 'bg-accent text-accent-foreground',
    )}
    aria-hidden="true"
  >
    <Icon name={call.status === 'acknowledged' ? 'on-my-way' : CALL_ICONS[call.type]} size={20} />
  </span>
  <span class="flex min-w-0 flex-1 flex-col">
    <span class="truncate text-[0.9375rem] leading-5 font-semibold text-foreground">{title}</span>
    {#if call.status === 'acknowledged'}
      <span class="truncate text-[0.8125rem] leading-5 text-muted-foreground tabular-nums">
        {mine
          ? m.calls_you_on_way()
          : m.calls_someone_on_way({ name: call.ackByName ?? m.calls_someone() })} ·
        <span aria-hidden="true">{formatCallAge(ackAge)}</span><span class="sr-only"
          >{m.calls_ago({ age: spokenCallAge(ackAge) })}</span
        >
      </span>
    {:else}
      <span
        class={cn(
          'text-[0.8125rem] leading-5 tabular-nums',
          late ? 'font-medium text-warning-soft-foreground' : 'text-muted-foreground',
        )}
      >
        {m.calls_waiting()} <span aria-hidden="true">{formatCallAge(age)}</span><span
          class="sr-only">{spokenCallAge(age)}</span
        >
      </span>
    {/if}
  </span>
  {#if serviceCalls.access.act}
    {#if call.status === 'open'}
      <Button
        {size}
        loading={busy}
        disabled={serviceCalls.busy !== null}
        onclick={() => serviceCalls.acknowledge([call.id])}
      >
        <Icon name="on-my-way" size={16} />
        {m.calls_on_my_way()}
      </Button>
    {:else}
      <Button
        {size}
        variant="outline"
        loading={busy}
        disabled={serviceCalls.busy !== null}
        onclick={() => serviceCalls.resolve([call.id])}
      >
        <Icon name="check-circle" size={16} />
        {m.common_done()}
      </Button>
    {/if}
  {/if}
  {#if serviceCalls.access.manage}
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}
          <IconButton
            {...props}
            size={touch ? 'touch' : 'md'}
            label={m.calls_more_for({ table: call.tableLabel, call: callLabel(call.type) })}
            icon="more"
            class="-mr-2"
          />
        {/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end">
        <DropdownMenu.Item variant="destructive" onSelect={() => serviceCalls.spam(call.id)}>
          <Icon name="forbidden" size={16} />
          {m.calls_mark_prank()}
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  {/if}
</li>
