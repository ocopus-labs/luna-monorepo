<script lang="ts">
  import { goto } from '$app/navigation';
  import { Alert } from '@ocopus/ui';
  import StoreMenuView from '$lib/store/StoreMenuView.svelte';
  import StoreFooter from '$lib/store/StoreFooter.svelte';
  import { tableStore } from '$lib/store/context.svelte';

  /**
   * The QR table menu (PRD 06 §5.8, U01): the table is known from the code,
   * so the diner is never asked for it, nor to sign in, before browsing.
   */
  const { info, menu, cart, slug, table, tableToken } = tableStore();
  const t = info.table;

  const blocked = $derived(
    !t || !t.valid
      ? 'This table’s QR code has changed. Ask the staff for the current one.'
      : t.paused
        ? 'Ordering from this table is paused. Please ask the staff.'
        : !t.seated
          ? 'Ask a staff member to seat you, then you can order from here.'
          : null,
  );

  const checkoutHref = $derived(
    `/order/${encodeURIComponent(slug)}/${encodeURIComponent(table)}/checkout${tableToken ? `?t=${encodeURIComponent(tableToken)}` : ''}`,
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
>
  {#snippet notice()}
    {#if blocked}
      <Alert tone="warning" class="mb-6" title={t?.valid === false ? 'This QR code is out of date' : 'You can look, not order yet'}>
        {blocked} You can still browse the menu.
      </Alert>
    {/if}
  {/snippet}
  {#snippet footer()}
    <StoreFooter name={info.business.name} />
  {/snippet}
</StoreMenuView>
