<script lang="ts">
  import {
    AGGREGATOR_CHANNEL_INFO,
    EXTERNAL_ORDER_ID_MAX_LENGTH,
    normalizeExternalOrderId,
    type AggregatorChannel,
  } from '@ocopus/domain/browser';
  import { Button, Dialog, Field, Input, OptionGroup, Skeleton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * "Online app" on the till (restroiq-gaps-brief §3.6, AG-05): an order
   * Swiggy or Zomato already took, keyed in so the kitchen gets a KOT and the
   * books get it right. Pick the app, type its order id; the server prices it
   * from the menu with no GST (the app pays it under section 9(5)) and records
   * it paid to the app. A drawer on phones and tablets, a dialog on desktop.
   */
  interface Props {
    open: boolean;
    /** Apps switched on in Settings › Online apps, in order. Null while loading. */
    channels: readonly AggregatorChannel[] | null;
    loadFailed: boolean;
    onRetry: () => void;
    current: { channel: AggregatorChannel; externalOrderId: string } | null;
    /** Settings › Online apps, for a manager when no app is on. */
    settingsHref: string | null;
    onApply: (app: { channel: AggregatorChannel; externalOrderId: string } | null) => void;
    onOpenChange: (open: boolean) => void;
  }

  let { open, channels, loadFailed, onRetry, current, settingsHref, onApply, onOpenChange }: Props =
    $props();

  const uid = $props.id();
  let idInput = $state<HTMLInputElement | null>(null);

  let channel = $state<string>('');
  let orderId = $state('');
  let tried = $state(false);

  $effect.pre(() => {
    if (open) {
      channel = current?.channel ?? channels?.[0] ?? '';
      orderId = current?.externalOrderId ?? '';
      tried = false;
    }
  });
  // The list can arrive after the dialog opened.
  $effect.pre(() => {
    if (open && !channel && channels?.length) channel = channels[0]!;
  });

  const options = $derived(
    (channels ?? []).map((c) => ({
      value: c,
      label: c === 'other' ? m.pos_app_other() : AGGREGATOR_CHANNEL_INFO[c].label,
    })),
  );
  const chosen = $derived(
    (channels ?? []).includes(channel as AggregatorChannel) ? (channel as AggregatorChannel) : null,
  );
  // Swiggy / Zomato are names; "the app" is words (aggregatorPayee's English fallback).
  const who = $derived(
    chosen && chosen !== 'other' ? AGGREGATOR_CHANNEL_INFO[chosen].label : m.pos_app_the_app(),
  );
  const idError = $derived.by(() => {
    if (!tried) return null;
    if (!orderId.trim()) return m.pos_app_id_required({ app: who });
    if (!normalizeExternalOrderId(orderId)) {
      return m.pos_app_id_format({ max: EXTERNAL_ORDER_ID_MAX_LENGTH });
    }
    return null;
  });

  function apply(event: SubmitEvent) {
    event.preventDefault();
    tried = true;
    if (!chosen || !normalizeExternalOrderId(orderId)) return;
    onApply({ channel: chosen, externalOrderId: orderId.trim() });
    onOpenChange(false);
  }
</script>

<Dialog.Root {open} {onOpenChange}>
  <Dialog.Content
    class="max-w-md"
    data-online-app-dialog
    onOpenAutoFocus={(e: Event) => {
      // The app is usually right already; the id is what gets typed.
      if (idInput) {
        e.preventDefault();
        idInput.focus();
      }
    }}
  >
    <Dialog.Header>
      <Dialog.Title>{m.pos_app_title()}</Dialog.Title>
      <Dialog.Description>
        {m.pos_app_lead({ app: who })}
      </Dialog.Description>
    </Dialog.Header>

    {#if channels === null && !loadFailed}
      <div class="flex flex-col gap-4" aria-busy="true">
        <div class="grid grid-cols-3 gap-2">
          {#each [0, 1, 2] as i (i)}<Skeleton class="h-14 rounded-xl" />{/each}
        </div>
        <Skeleton class="h-12 rounded-lg" />
      </div>
    {:else if loadFailed && channels === null}
      <div class="flex flex-col gap-3 border-y py-4" role="alert">
        <p class="text-sm text-foreground">{m.pos_app_load_failed()}</p>
        <Button variant="outline" size="touch" class="self-start" onclick={onRetry}
          >{m.common_try_again()}</Button
        >
      </div>
    {:else if (channels ?? []).length === 0}
      <div class="flex flex-col gap-3 border-y py-4" role="status">
        <p class="text-sm text-foreground">{m.pos_app_none()}</p>
        {#if settingsHref}
          <Button variant="outline" size="touch" href={settingsHref} class="self-start"
            >{m.pos_app_set_up()}</Button
          >
        {:else}
          <p class="text-sm text-muted-foreground">{m.pos_app_ask_manager()}</p>
        {/if}
      </div>
    {:else}
      <form class="flex flex-col gap-5" onsubmit={apply} novalidate>
        <div class="flex flex-col gap-2">
          <p id="{uid}-app" class="text-sm font-medium text-foreground">{m.pos_app_app()}</p>
          <OptionGroup
            mode="single"
            layout="grid"
            {options}
            value={channel}
            onChange={(v) => (channel = v)}
            aria-labelledby="{uid}-app"
            class={options.length === 3 ? 'grid-cols-3' : undefined}
          />
        </div>
        <Field.Root invalid={!!idError} required>
          <Field.Label>{m.pos_app_order_id()}</Field.Label>
          <Input
            bind:ref={idInput}
            bind:value={orderId}
            autocomplete="off"
            autocapitalize="characters"
            spellcheck={false}
            maxlength={EXTERNAL_ORDER_ID_MAX_LENGTH + 8}
            placeholder="4521"
            class="h-12 font-mono text-base"
          />
          {#if idError}
            <Field.Error message={idError} />
          {:else}
            <Field.Description>{m.pos_app_id_hint()}</Field.Description>
          {/if}
        </Field.Root>
        <Dialog.Footer>
          {#if current}
            <Button
              variant="ghost"
              size="touch"
              class="sm:mr-auto"
              onclick={() => {
                onApply(null);
                onOpenChange(false);
              }}>{m.pos_app_not_app_order()}</Button
            >
          {/if}
          <Button type="submit" size="touch" disabled={!chosen}>
            {current ? m.pos_app_update() : m.pos_app_ring_up()}
          </Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
