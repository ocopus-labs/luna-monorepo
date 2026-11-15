<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { storePath } from '$lib/guest-host';
  import CallStaffButton from '$lib/store/CallStaffButton.svelte';
  import CallStrip from '$lib/store/CallStrip.svelte';
  import { GuestCallsState } from '$lib/store/guest-calls.svelte';
  import { Alert, Button, EmptyState } from '@ocopus/ui';
  import HubLink from '$lib/store/HubLink.svelte';
  import StoreMenuView from '$lib/store/StoreMenuView.svelte';
  import StoreFooter from '$lib/store/StoreFooter.svelte';
  import YourOrderLink from '$lib/store/YourOrderLink.svelte';
  import { tableStore } from '$lib/store/context.svelte';
  import { m } from '@ocopus/i18n/messages';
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
  // QA-8 P3-5: a table the link doesn't match (no such table, or an old or
  // incomplete QR: the API answers the same "invalid" for both, so table
  // numbers aren't probed) gets its own page before the menu, never a menu
  // that fails at send. The guest may still choose to browse.
  let browseAnyway = $state(false);
  const tableNotFound = $derived(!!t && !t.valid && !browseAnyway);
  let checking = $state(false);
  let recheckNote = $state<string | null>(null);

  async function recheck() {
    checking = true;
    recheckNote = null;
    try {
      const next = await store.recheckTable();
      if (next.table?.valid && !next.table.paused && !next.table.seated) {
        recheckNote = m.store_table_still_not_seated();
      }
    } catch {
      recheckNote = m.store_table_unreachable();
    } finally {
      checking = false;
    }
  }

  const blocked = $derived(
    !t || !t.valid
      ? m.store_table_qr_changed()
      : t.paused
        ? m.store_table_paused()
        : !t.seated
          ? m.store_table_not_seated()
          : null,
  );

  // Call staff (restroiq-gaps-brief §2.5): server-read, re-read here if the
  // server couldn't, then polled while a call is live.
  // svelte-ignore state_referenced_locally
  const calls = new GuestCallsState(slug, { table, t: tableToken }, data.calls ?? null);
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

{#if tableNotFound}
  <main
    class="flex min-h-dvh items-center justify-center bg-background px-6 py-16"
    data-testid="table-not-found"
  >
    <div class="w-full max-w-sm">
      <EmptyState
        icon="not-found"
        title={m.store_table_not_found_title()}
        description={m.store_table_not_found_body({ table })}
        level={2}
      >
        {#snippet actions()}
          <Button variant="outline" class="rounded-full" onclick={() => (browseAnyway = true)}
            >{m.store_table_browse_only()}</Button
          >
          <HubLink />
        {/snippet}
      </EmptyState>
    </div>
  </main>
{:else}
  <StoreMenuView
    {menu}
    {cart}
    currency={info.business.currency}
    name={info.business.name}
    logo={info.business.logo}
    status={m.store_table_status({ table })}
    tone="none"
    checkoutLabel={blocked ? m.store_table_ask_staff() : m.store_continue()}
    checkoutDisabled={!!blocked}
    onCheckout={() => goto(checkoutHref)}
    storefront={info.storefront}
    hours={info.hours}
    timeZone={info.business.timezone}
    {slug}
    dismissedAnnouncement={data.dismissedAnnouncement ?? null}
  >
    {#snippet headerActions()}
      <CallStaffButton {calls} where={m.store_table_label({ table })} />
    {/snippet}
    {#snippet top()}
      <YourOrderLink order={calls.data?.yourOrder} />
      <CallStrip {calls} />
    {/snippet}
    {#snippet notice()}
      {#snippet retry()}
        <Button variant="outline" size="sm" onclick={recheck} loading={checking}>
          {checking ? m.store_checking() : m.store_try_again()}
        </Button>
      {/snippet}
      {#if blocked}
        <Alert
          tone="warning"
          class="mb-6"
          title={t?.valid === false
            ? m.store_table_qr_out_of_date()
            : m.store_table_look_not_order()}
          actions={notSeated ? retry : undefined}
        >
          {blocked}
          {notSeated ? m.store_table_cart_kept() : m.store_table_can_browse()}
          {#if notSeated && recheckNote && !checking}
            <span class="mt-1 block">{recheckNote}</span>
          {/if}
        </Alert>
      {/if}
    {/snippet}
    {#snippet footer()}
      <StoreFooter name={info.business.name} {slug} storefront={info.storefront} />
    {/snippet}
  </StoreMenuView>
{/if}
