<script lang="ts">
  import { onMount } from 'svelte';
  import { Button, Icon } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { storePath } from '$lib/guest-host';
  import { GuestPush } from './guest-push.svelte';

  /**
   * "Get updates on this order" (CX10, consumer-pages-plan v2 §10): one tap,
   * and only then does the browser ask. Shown while the order is moving, on
   * browsers that can show notifications, when the server has push set up;
   * otherwise nothing (no fake switch). A signed-in guest's own order lands
   * on their account (every order reaches this browser), with a way to the
   * switches.
   */
  let {
    token,
    delivery = false,
    signedIn = false,
  }: { token: string; delivery?: boolean; signedIn?: boolean } = $props();

  // svelte-ignore state_referenced_locally
  const push = new GuestPush(token);
  onMount(() => void push.start());

  const visible = $derived(['off', 'busy', 'on', 'blocked'].includes(push.status));
  const on = $derived(push.status === 'on');
  const body = $derived(
    push.status === 'blocked'
      ? m.store_track_push_blocked()
      : on
        ? push.scope === 'account'
          ? m.store_track_push_on_account()
          : m.store_track_push_on_order()
        : delivery
          ? m.store_track_push_body_delivery()
          : m.store_track_push_body(),
  );
</script>

{#if visible}
  <section class="flex flex-col gap-2 py-5" aria-labelledby="guest-push-title" data-testid="guest-push" data-state={push.status}>
    <div class="flex items-start gap-4">
      <span
        class="flex size-10 shrink-0 items-center justify-center rounded-full {on
          ? 'bg-success-soft text-success-soft-foreground'
          : 'bg-muted text-muted-foreground'}"
        aria-hidden="true"
      >
        <Icon name={push.status === 'blocked' ? 'bell-off' : on ? 'notifications' : 'bell'} size={20} />
      </span>
      <div class="min-w-0 flex-1">
        <h2 id="guest-push-title" class="text-[0.9375rem] font-semibold">
          {on ? m.store_track_push_on_title() : m.store_track_push_title()}
        </h2>
        <p class="mt-0.5 text-sm leading-6 text-pretty text-muted-foreground" aria-live="polite">{body}</p>
        {#if on && signedIn}
          <a
            href={storePath('/account/notifications')}
            class="mt-1 inline-flex min-h-11 items-center text-sm font-medium text-foreground underline underline-offset-2 hover:text-primary"
          >
            {m.store_track_push_manage()}
          </a>
        {/if}
      </div>
      {#if push.status === 'off' || (push.status === 'busy' && !push.scope)}
        <Button
          size="sm"
          class="min-h-11 shrink-0 rounded-full px-4"
          loading={push.status === 'busy'}
          onclick={() => push.turnOn()}
          data-testid="guest-push-on"
        >
          {m.store_track_push_turn_on()}
        </Button>
      {:else if on || push.status === 'busy'}
        <Button
          variant="ghost"
          size="sm"
          class="min-h-11 shrink-0 rounded-full px-4"
          loading={push.status === 'busy'}
          onclick={() => push.turnOff()}
          data-testid="guest-push-off"
        >
          {m.store_track_push_turn_off()}
        </Button>
      {/if}
    </div>
    {#if push.failed}
      <p class="pl-14 text-sm text-destructive" role="alert">
        {push.failed === 'on' ? m.store_track_push_failed() : m.store_track_push_off_failed()}
      </p>
    {/if}
  </section>
{/if}
