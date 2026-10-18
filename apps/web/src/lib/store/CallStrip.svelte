<script lang="ts">
  import { useNow } from '@ocopus/client-core/svelte';
  import { SERVICE_REQUEST_COPY, type ServiceRequestType } from '@ocopus/domain/browser';
  import { Button, Icon, cn, type IconName } from '@ocopus/ui';
  import type { GuestCallsState } from './guest-calls.svelte';
  import { money } from './customer.svelte';
  import { storePath } from '$lib/guest-host';

  /**
   * The quiet strip under the store header while a call is live (restroiq-
   * gaps-brief §2.5): "Waiter called · 0:12", then "Someone’s on the way",
   * gone once staff are done. With a bill call and an accepted order, the
   * bill and a way to pay it here. The guest can cancel their own call.
   */
  interface Props {
    calls: GuestCallsState;
    /** The tracker page: link to its own pay section instead of the tracker. */
    payHref?: (trackingToken: string) => string;
    class?: string;
  }
  let { calls, payHref = (t) => storePath(`/order/track/${encodeURIComponent(t)}#pay`), class: className }: Props = $props();

  const now = useNow(1000);
  const timer = (createdAt: string) => {
    const s = Math.max(0, Math.floor((now.current - calls.skewMs - Date.parse(createdAt)) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const ICONS: Record<ServiceRequestType, IconName> = {
    waiter: 'call-waiter',
    bill: 'call-bill',
    water: 'call-water',
  };
  const bill = $derived(calls.data?.bill ?? null);
  const hasBillCall = $derived(calls.live.some((r) => r.type === 'bill'));
</script>

{#if calls.enabled && calls.live.length > 0}
  <section
    aria-label="Your calls"
    class={cn('mb-6 flex flex-col divide-y divide-border/70 rounded-2xl bg-muted/70 dark:bg-muted/50', className)}
  >
    <ul aria-live="polite" class="flex flex-col divide-y divide-border/70">
      {#each calls.live as r (r.id)}
        {@const taken = !!r.acknowledgedAt}
        <li class="flex min-h-14 items-center gap-3 px-4 py-2.5">
          <span
            class={cn(
              'flex size-9 shrink-0 items-center justify-center rounded-full',
              taken ? 'bg-success-soft text-success-soft-foreground' : 'bg-background text-foreground',
            )}
            aria-hidden="true"
          >
            <Icon name={taken ? 'on-my-way' : ICONS[r.type]} size={20} />
          </span>
          <p class="min-w-0 flex-1 text-[0.9375rem] leading-5">
            {#if taken}
              <span class="font-semibold">Someone’s on the way</span>
              <span class="block text-[0.8125rem] text-muted-foreground"
                >{SERVICE_REQUEST_COPY[r.type].guest}</span
              >
            {:else}
              <span class="font-semibold">{SERVICE_REQUEST_COPY[r.type].strip}</span>
              <span class="text-muted-foreground tabular-nums" aria-hidden="true">
                · {timer(r.createdAt)}</span
              >
              <span class="block text-[0.8125rem] text-muted-foreground">Staff have been told</span>
            {/if}
          </p>
          {#if r.mine && !taken}
            <Button
              variant="ghost"
              size="sm"
              class="shrink-0 text-muted-foreground"
              loading={calls.cancelling === r.id}
              onclick={() => calls.cancel(r.id)}
              aria-label="Cancel: {SERVICE_REQUEST_COPY[r.type].guest}">Cancel</Button
            >
          {/if}
        </li>
      {/each}
    </ul>
    {#if hasBillCall && bill}
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        <p class="min-w-0 flex-1 text-[0.9375rem]">
          Your bill is <span class="font-semibold tabular-nums">{money(bill.balanceDue, bill.currency)}</span>.
          You can also pay here.
        </p>
        <Button href={payHref(bill.trackingToken)} size="sm" variant="outline" class="shrink-0">
          Pay now <Icon name="arrow-right" size={16} />
        </Button>
      </div>
    {/if}
  </section>
{/if}
