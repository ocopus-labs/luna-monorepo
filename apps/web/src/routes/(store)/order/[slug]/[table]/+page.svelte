<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { storePath } from '$lib/guest-host';
  import CallStaffButton from '$lib/store/CallStaffButton.svelte';
  import CallStrip from '$lib/store/CallStrip.svelte';
  import { GuestCallsState } from '$lib/store/guest-calls.svelte';
  import { Alert, Button } from '@ocopus/ui';
  import StoreMenuView from '$lib/store/StoreMenuView.svelte';
  import StoreFooter from '$lib/store/StoreFooter.svelte';
  import { tableStore } from '$lib/store/context.svelte';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();

  /**
   * The QR table menu (PRD 06 §5.8, U01): the table is known from the code,
   * so the diner is never asked for it, nor to sign in, before browsing.
   */
  const store = tableStore();
  const { menu, cart, slug, table, tableToken } = store;
  const info = $derived(store.info);
  const t = $derived(info.table);
  // Only with the owner's seated gate on (BE-OO-25, off by default): the
  // diner keeps the cart and re-checks once staff have seated them.
  const notSeated = $derived(!!t && t.valid && !t.paused && !t.seated);
  let checking = $state(false);
  let recheckNote = $state<string | null>(null);

  async function recheck() {
    checking = true;
    recheckNote = null;
    try {
      const next = await store.recheckTable();
      if (next.table?.valid && !next.table.paused && !next.table.seated) {
        recheckNote = 'Still not seated. Ask the staff, then try again.';
      }
    } catch {
      recheckNote = 'We couldn’t reach the restaurant. Check your connection and try again.';
    } finally {
      checking = false;
    }
  }

  const blocked = $derived(
    !t || !t.valid
      ? 'This table’s QR code has changed. Ask the staff for the current one.'
      : t.paused
        ? 'Ordering from this table is paused. Please ask the staff.'
        : !t.seated
          ? 'Ask a staff member to seat you, then you can order from here.'
          : null,
  );

  // Call staff (restroiq-gaps-brief §2.5): server-read, re-read here if the
  // server couldn't, then polled while a call is live.
  // svelte-ignore state_referenced_locally
  const calls = new GuestCallsState(
    slug,
    { table, t: tableToken },
    data.calls ?? null,
  );
  onMount(() => {
    if (!calls.data) void calls.refresh();
  });
  $effect(() => {
    if (calls.live.length > 0) return calls.watch();
  });

  const checkoutHref = $derived(
    storePath(
      `/order/${encodeURIComponent(slug)}/${encodeURIComponent(table)}/checkout${tableToken ? `?t=${encodeURIComponent(tableToken)}` : ''}`,
    ),
  );
</script>

<StoreMenuView
  {menu}
  {cart}
  currency={info.business.currency}
  name={info.business.name}
  logo={info.business.logo}
  status={`Table ${table} · Dine in`}
  tone="none"
  checkoutLabel={blocked ? 'Ask staff to order' : 'Continue'}
  checkoutDisabled={!!blocked}
  onCheckout={() => goto(checkoutHref)}
  storefront={info.storefront}
  hours={info.hours}
  timeZone={info.business.timezone}
  {slug}
  dismissedAnnouncement={data.dismissedAnnouncement ?? null}
>
  {#snippet headerActions()}
    <CallStaffButton {calls} where={`Table ${table}`} />
  {/snippet}
  {#snippet top()}
    <CallStrip {calls} />
  {/snippet}
  {#snippet notice()}
    {#snippet retry()}
      <Button variant="outline" size="sm" onclick={recheck} loading={checking}>
        {checking ? 'Checking…' : 'Try again'}
      </Button>
    {/snippet}
    {#if blocked}
      <Alert
        tone="warning"
        class="mb-6"
        title={t?.valid === false ? 'This QR code is out of date' : 'You can look, not order yet'}
        actions={notSeated ? retry : undefined}
      >
        {blocked}
        {notSeated ? 'Your cart is kept while you wait.' : 'You can still browse the menu.'}
        {#if notSeated && recheckNote && !checking}
          <span class="mt-1 block">{recheckNote}</span>
        {/if}
      </Alert>
    {/if}
  {/snippet}
  {#snippet footer()}
    <StoreFooter name={info.business.name} storefront={info.storefront} />
  {/snippet}
</StoreMenuView>
