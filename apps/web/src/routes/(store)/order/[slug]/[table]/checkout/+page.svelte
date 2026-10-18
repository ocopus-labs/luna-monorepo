<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { storePath } from '$lib/guest-host';
  import { Alert, Button, Field, Input, Spinner } from '@ocopus/ui';
  import {
    ApiError,
    attemptFor,
    attemptStore,
    browserStorage,
    placeTableOrder,
    toOrderItems,
    trackerPath,
    type CheckoutAttempt,
  } from '@ocopus/client-core';
  import { checkoutContactSchema } from '@ocopus/validation';
  import BillRows from '$lib/store/BillRows.svelte';
  import CartLines from '$lib/store/CartLines.svelte';
  import GuestNotice from '$lib/store/GuestNotice.svelte';
  import StoreHeader from '$lib/store/StoreHeader.svelte';
  import { tableStore } from '$lib/store/context.svelte';
  import { afterRateLimit, money, storeClient } from '$lib/store/customer.svelte';

  /**
   * QR checkout (PRD 06 §5.8, qr-ordering-simple-brief G3/G4): name and phone
   * (+ the table PIN when the owner turned it on), then "Send order to the
   * restaurant" with one idempotency key per attempt. On success the guest
   * goes straight to the tracker (`?placed=1`). Nothing is paid here: the
   * table pays at the end, from the tracker or at the counter.
   */
  const store = tableStore();
  const { cart, slug, table, tableToken } = store;
  const info = $derived(store.info);
  const currency = $derived(info.business.currency);
  const menuHref = storePath(
    `/order/${encodeURIComponent(slug)}/${encodeURIComponent(table)}${tableToken ? `?t=${encodeURIComponent(tableToken)}` : ''}`,
  );
  const attempts = attemptStore(browserStorage(), `table:${slug}:${table}`);

  let name = $state('');
  let phone = $state('');
  let pin = $state('');
  let askPin = $state(store.info.table?.pinRequired === true);
  let errors = $state<Record<string, string>>({});
  let placing = $state(false);
  let placeError = $state<{ title: string; body?: string; notSeated?: boolean } | null>(null);
  let checking = $state(false);
  let recheckNote = $state<string | null>(null);
  let online = $state(true);
  const tableBlock = $derived(
    !info.table?.valid
      ? 'This table’s QR code has changed. Ask the staff for the current one.'
      : info.table.paused
        ? 'Ordering from this table is paused. Please ask the staff.'
        : !info.table.seated
          ? 'Ask a staff member to seat you, then you can order.'
          : null,
  );
  // The owner's seated gate (BE-OO-25, off by default): the cart stays, and
  // "Try again" re-reads the table once staff have seated the diner.
  const notSeated = $derived(
    placeError?.notSeated === true ||
      (!!info.table?.valid && !info.table.paused && !info.table.seated),
  );

  async function recheck() {
    checking = true;
    recheckNote = null;
    try {
      const next = await store.recheckTable();
      if (next.table?.valid && !next.table.paused && !next.table.seated) {
        recheckNote = 'Still not seated. Ask the staff, then try again.';
      } else if (placeError?.notSeated) {
        placeError = null;
      }
    } catch {
      recheckNote = 'We couldn’t reach the restaurant. Check your connection and try again.';
    } finally {
      checking = false;
    }
  }

  const canPlace = $derived(
    online && !tableBlock && !placing && cart.count > 0 && cart.quoteStatus === 'ready' && !cart.hasProblems,
  );

  onMount(() => {
    online = navigator.onLine;
    const up = () => (online = true);
    const down = () => (online = false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    // A reload after the order went through but before we left: it exists,
    // so show its tracker rather than a second checkout.
    const a = attempts.read();
    if (a?.trackingToken) void openTracker(a.trackingToken);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  });

  async function openTracker(trackingToken: string) {
    attempts.clear();
    try {
      // "Order more" on the tracker goes back to this table's menu.
      sessionStorage.setItem(`qr-menu:${trackingToken}`, menuHref);
    } catch {
      // Storage blocked: the tracker just doesn't offer "Order more".
    }
    await goto(storePath(`${trackerPath(trackingToken)}?placed=1`), { replaceState: true });
  }

  async function place() {
    placeError = null;
    const c = checkoutContactSchema.safeParse({ name, phone });
    const next: Record<string, string> = {};
    if (!c.success) for (const i of c.error.issues) next[String(i.path[0])] ??= i.message;
    if (askPin && !/^\d{4}$/.test(pin)) next.pin = 'Enter the 4-digit table PIN';
    errors = next;
    if (!c.success || Object.keys(next).length > 0) return;

    const body = {
      tableNumber: table,
      ...(tableToken && { tableToken }),
      customerName: c.data.name,
      customerPhone: c.data.phone,
      items: toOrderItems(cart.cart),
    };
    const attempt = attemptFor(attempts.read(), JSON.stringify(body));
    attempts.write(attempt);
    placing = true;
    try {
      const result = await afterRateLimit(() => placeTableOrder(storeClient(), slug, {
        ...body,
        idempotencyKey: attempt.key,
        ...(askPin && { tablePin: pin }),
      }));
      const bound: CheckoutAttempt = {
        ...attempt,
        orderId: result.orderId,
        trackingToken: result.trackingToken,
        orderNumber: String(result.dailyNumber ?? result.orderNumber),
      };
      // Kept until we've left, so a reload in between can't place it twice.
      attempts.write(bound);
      cart.clear();
      await openTracker(result.trackingToken);
    } catch (err) {
      handleError(err);
    } finally {
      placing = false;
    }
  }

  function handleError(err: unknown) {
    if (!(err instanceof ApiError) || err.status === 0 || err.status >= 500) {
      placeError = { title: 'We couldn’t reach the restaurant', body: 'Check your connection and try again. You won’t order twice.' };
      return;
    }
    switch (err.code) {
      case 'TABLE_NOT_SEATED':
        recheckNote = null;
        placeError = {
          title: 'Ask a staff member to seat you',
          body: 'Once you’re seated, you can order from here. Your cart is kept.',
          notSeated: true,
        };
        return;
      case 'TABLE_PIN_REQUIRED':
        askPin = true;
        placeError = { title: 'Enter the table PIN', body: 'The staff can tell you the 4-digit PIN for this table.' };
        return;
      case 'TABLE_PIN_INVALID':
        askPin = true;
        errors = { ...errors, pin: 'That PIN isn’t right. Check with the staff.' };
        return;
      case 'TABLE_PIN_LOCKED':
        placeError = { title: 'Too many tries', body: 'Wait a few minutes, or ask the staff to take your order.' };
        return;
      case 'TABLE_PENDING_LIMIT':
        placeError = { title: 'The restaurant is checking your last order', body: 'Once they accept it you can order more.' };
        return;
      case 'QR_DEVICE_LIMIT':
      case 'QR_PHONE_LIMIT':
        placeError = { title: 'That’s a lot of orders', body: 'Please wait a little, or ask the staff.' };
        return;
      case 'QR_ORDERING_BLOCKED':
      case 'TABLE_QR_PAUSED':
      case 'SELF_ORDER_DISABLED':
        placeError = { title: 'Ordering is unavailable', body: 'Please ask the staff.' };
        return;
      case 'TABLE_QR_INVALID':
        placeError = { title: 'This QR code is out of date', body: 'Ask the staff for the current one.' };
        return;
      case 'ORDER_ITEM_INVALID':
        cart.requestQuote(0);
        placeError = { title: 'Something in your order changed', body: err.message };
        return;
      case 'ITEM_OUT_OF_STOCK':
        cart.requestQuote(0);
        placeError = { title: 'Something just sold out', body: err.message };
        return;
      default:
        placeError = { title: 'We couldn’t send your order', body: err.message };
    }
  }
</script>

<svelte:head><title>Checkout · {info.business.name}</title></svelte:head>

<div class="min-h-dvh bg-background">
  <StoreHeader
    name={info.business.name}
    logo={info.business.logo}
    status={`Table ${table} · Dine in`}
    back={{ href: menuHref, label: 'Back to the menu' }}
    subtitle="Your order"
  />

  <main class="mx-auto flex w-full max-w-[40rem] flex-col divide-y divide-border px-5 pt-6 pb-40">
    {#if cart.count === 0}
      <section class="flex flex-col items-center gap-4 py-16 text-center">
        <h2 class="text-xl font-semibold">Your cart is empty</h2>
        <Button href={menuHref} size="touch" class="rounded-full">Browse the menu</Button>
      </section>
    {:else}
      <section class="pb-6" aria-labelledby="order-title">
        <h2 id="order-title" class="text-lg font-semibold">Order</h2>
        <CartLines {cart} {currency} compact />
      </section>

      <section class="py-6" aria-labelledby="you-title">
        <h2 id="you-title" class="text-lg font-semibold">Your details</h2>
        <p class="mt-1 text-sm text-muted-foreground">So the restaurant can find you if something’s up.</p>
        <div class="mt-4 flex flex-col gap-4">
          <Field.Root invalid={!!errors.name} required>
            <Field.Label>Name</Field.Label>
            <Input bind:value={name} autocomplete="name" class="h-12 text-base" />
            {#if errors.name}<Field.Error message={errors.name} />{/if}
          </Field.Root>
          <Field.Root invalid={!!errors.phone} required>
            <Field.Label>Mobile number</Field.Label>
            <div class="flex items-center gap-2">
              <span class="flex h-12 items-center rounded-xl border border-input bg-muted px-3 text-base text-muted-foreground">+91</span>
              <Input bind:value={phone} type="tel" inputmode="tel" autocomplete="tel-national" class="h-12 flex-1 text-base" />
            </div>
            {#if errors.phone}<Field.Error message={errors.phone} />{/if}
          </Field.Root>
          <GuestNotice restaurantName={info.business.name} {slug} surface="qr" />
          {#if askPin}
            <Field.Root invalid={!!errors.pin} required>
              <Field.Label>Table PIN</Field.Label>
              <Field.Description>The 4-digit PIN the staff gave you for this table.</Field.Description>
              <Input bind:value={pin} inputmode="numeric" maxlength={4} autocomplete="one-time-code" class="h-12 w-32 text-center text-lg tracking-[0.4em] tabular-nums" />
              {#if errors.pin}<Field.Error message={errors.pin} />{/if}
            </Field.Root>
          {/if}
        </div>
      </section>

      <section class="py-6">
        <BillRows quote={cart.quote} status={cart.quoteStatus} error={cart.quoteError} {currency} onRetry={() => cart.requestQuote(0)} />
      </section>
    {/if}
  </main>

  {#if cart.count > 0}
    <div class="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur">
      <div class="mx-auto max-w-[40rem]">
        {#snippet seatActions()}
          {#if notSeated}
            <Button variant="outline" size="sm" onclick={recheck} loading={checking}>
              {checking ? 'Checking…' : 'Try again'}
            </Button>
          {/if}
        {/snippet}
        {#snippet seatNote()}
          {#if notSeated && recheckNote && !checking}<span class="mt-1 block">{recheckNote}</span>{/if}
        {/snippet}
        {#if placeError}
          <Alert
            tone={placeError.notSeated ? 'warning' : 'destructive'}
            title={placeError.title}
            class="mb-3"
            actions={placeError.notSeated ? seatActions : undefined}
          >{placeError.body}{@render seatNote()}</Alert>
        {:else if tableBlock}
          <Alert tone="warning" class="mb-3" actions={notSeated ? seatActions : undefined}>
            {tableBlock}{notSeated ? ' Your cart is kept.' : ''}{@render seatNote()}
          </Alert>
        {:else if !online}
          <Alert tone="warning" class="mb-3">You’re offline. Reconnect to send your order.</Alert>
        {/if}
        <Button
          size="touch"
          class="h-14 w-full justify-between rounded-full bg-foreground px-6 text-background hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground"
          disabled={!canPlace}
          onclick={place}
        >
          <span class="font-semibold">
            {#if placing}<Spinner class="mr-2 inline" />{/if}{placing ? 'Sending…' : 'Send order to the restaurant'}
          </span>
          <span class="tabular-nums">{cart.quote ? money(cart.quote.pricing.total, currency) : 'Total unavailable'}</span>
        </Button>
        <p class="mt-2 text-center text-sm text-muted-foreground">You’ll pay at the end.</p>
      </div>
    </div>
  {/if}
</div>
