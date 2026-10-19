<script lang="ts">
  import { useNow } from '@ocopus/client-core/svelte';
  import { Alert, Button, Field, Icon, Input, Sheet, cn, type IconName } from '@ocopus/ui';
  import type { ServiceRequestType } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { GUEST_CALL_OPTIONS, type GuestCallsState } from './guest-calls.svelte';

  /**
   * "Call staff" in the store header (restroiq-gaps-brief §2.5): a bell that
   * opens a bottom sheet with three large choices, Call waiter, Bring the
   * bill and Water. No name, no phone; the table QR is the gate. A choice
   * already asked for shows how long ago and doesn't ask again.
   */
  interface Props {
    calls: GuestCallsState;
    /** "Table 4". */
    where: string;
    /** On the dark header block (store pages) or a plain page (tracker). */
    surface?: 'header' | 'page';
  }
  let { calls, where, surface = 'header' }: Props = $props();

  const now = useNow(1000);
  const ICONS: Record<ServiceRequestType, IconName> = {
    waiter: 'call-waiter',
    bill: 'call-bill',
    water: 'call-water',
  };
  const liveCount = $derived(calls.live.length);

  function ago(createdAt: string): string {
    const s = Math.max(0, Math.floor((now.current - calls.skewMs - Date.parse(createdAt)) / 1000));
    return s < 60 ? m.format_just_now() : m.store_call_minutes_ago({ count: Math.floor(s / 60) });
  }
</script>

{#if calls.enabled}
  <Button
    variant="ghost"
    aria-haspopup="dialog"
    aria-expanded={calls.sheetOpen}
    class={cn(
      'relative h-11 shrink-0 gap-1.5 rounded-xl px-3 font-semibold',
      surface === 'header'
        ? 'bg-background/10 text-background hover:bg-background/15 hover:text-background dark:bg-background/50 dark:text-foreground dark:hover:bg-background/70'
        : 'border',
    )}
    onclick={() => {
      calls.message = null;
      calls.sheetOpen = true;
    }}
  >
    <Icon name="call-staff" size={20} />
    <span>{m.store_call_title()}</span>
    {#if liveCount > 0}
      <span
        class="absolute -top-1 -right-1 size-3 rounded-full bg-warning ring-2 ring-foreground dark:ring-muted"
        aria-hidden="true"
      ></span>
      <span class="sr-only">{m.store_call_asked_count({ count: liveCount })}</span>
    {/if}
  </Button>

  <Sheet.Root bind:open={calls.sheetOpen}>
    <Sheet.Content
      side="bottom"
      class="flex max-h-[92dvh] flex-col p-0 md:inset-x-auto md:left-1/2 md:w-[min(32rem,calc(100%-3rem))] md:-translate-x-1/2 md:rounded-t-[1.75rem]"
    >
      <div class="mx-auto mt-2 h-1.5 w-10 rounded-full bg-border" aria-hidden="true"></div>
      <Sheet.Header class="px-5 pt-3">
        <Sheet.Title class="text-xl font-semibold">{m.store_call_title()}</Sheet.Title>
        <Sheet.Description class="text-sm text-muted-foreground"
          >{m.store_call_sheet_body({ where })}</Sheet.Description
        >
      </Sheet.Header>
      <div
        class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pt-2 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
      >
        <ul class="flex flex-col gap-2.5">
          {#each GUEST_CALL_OPTIONS as o (o.type)}
            {@const live = calls.liveOf(o.type)}
            <li>
              <Button
                variant="outline"
                class={cn(
                  'h-auto min-h-[4.5rem] w-full justify-start gap-4 rounded-2xl px-4 py-3 text-left whitespace-normal',
                  live && 'border-primary/40 bg-accent hover:bg-accent',
                )}
                loading={calls.sending === o.type}
                disabled={calls.sending !== null}
                onclick={() => calls.call(o.type)}
              >
                <span
                  class={cn(
                    'flex size-11 shrink-0 items-center justify-center rounded-full',
                    live ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground',
                  )}
                  aria-hidden="true"
                >
                  <Icon name={live?.acknowledgedAt ? 'on-my-way' : ICONS[o.type]} size={24} variant="duotone" />
                </span>
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="text-[1.0625rem] leading-6 font-semibold text-foreground">{o.label}</span>
                  <span class="text-[0.875rem] leading-5 font-normal text-muted-foreground">
                    {#if live?.acknowledgedAt}
                      {m.store_call_on_the_way()}
                    {:else if live}
                      {m.store_call_asked_ago({ age: ago(live.createdAt) })}
                    {:else}
                      {o.hint}
                    {/if}
                  </span>
                </span>
                {#if live}<Icon name="check-circle" size={20} class="shrink-0 text-primary" />{/if}
              </Button>
            </li>
          {/each}
        </ul>

        {#if calls.pinNeeded}
          <Field.Root>
            <Field.Label>{m.store_call_pin_label()}</Field.Label>
            <Field.Description>{m.store_call_pin_hint()}</Field.Description>
            <Input
              bind:value={calls.pin}
              inputmode="numeric"
              maxlength={4}
              autocomplete="one-time-code"
              class="h-12 w-32 text-center text-lg tracking-[0.4em] tabular-nums"
            />
          </Field.Root>
        {/if}

        {#if calls.message}
          {#if calls.message.tone === 'note'}
            <p class="flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <Icon name="check-circle" size={16} class="text-success" />{calls.message.text}
            </p>
          {:else}
            <Alert tone="warning">{calls.message.text}</Alert>
          {/if}
        {/if}
      </div>
    </Sheet.Content>
  </Sheet.Root>
{/if}
