<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import {
    Alert,
    Button,
    Field,
    Input,
    RadioGroup,
    Spinner,
    type RadioOption,
  } from '@ocopus/ui';
  import {
    ApiError,
    addressText,
    attemptFor,
    attemptStore,
    browserStorage,
    checkoutOnline,
    createAddress,
    createRazorpayOrder,
    fetchAddresses,
    fetchTrackedOrder,
    startDodoCheckout,
    toOrderItems,
    trackerPath,
    updateAddress,
    verifyRazorpay,
    type CheckoutAttempt,
    type CustomerAddress,
  } from '@ocopus/client-core';
  import { checkoutContactSchema, indianAddressSchema } from '@ocopus/validation';
  import AddressFields, { type AddressDraft } from '$lib/store/AddressFields.svelte';
  import BillRows from '$lib/store/BillRows.svelte';
  import CartLines from '$lib/store/CartLines.svelte';
  import LocationPicker from '$lib/store/LocationPicker.svelte';
  import SignInSheet from '$lib/store/SignInSheet.svelte';
  import StoreHeader from '$lib/store/StoreHeader.svelte';
  import { onlineStore, storeStatus } from '$lib/store/context.svelte';
  import { afterRateLimit, customer, money, storeClient } from '$lib/store/customer.svelte';
  import { payWithRazorpay, verifyWithRetry } from '$lib/store/razorpay';

  /**
   * Online checkout (PRD 06 §5.4–5.7): contact, delivery address with a pin,
   * coupon, the server bill, payment, Place. One idempotency key per attempt
   * (ONL-FR-26); once the order exists, payment retries stay on it
   * (ONL-FR-27); a stored attempt is recovered by its order id (ONL-FR-28).
   */
  const store = onlineStore();
  const config = $derived(store.config);
  const { cart, slug } = store;
  const currency = $derived(config.business.currency);
  const menuHref = `/order-online/${slug}`;
  const attempts = attemptStore(browserStorage(), `online:${slug}`);

  let name = $state('');
  let phone = $state('');
  let email = $state('');
  let couponInput = $state(cart.cart.couponCode ?? '');
  let addresses = $state<CustomerAddress[]>([]);
  let addressId = $state<string>('new');
  let draft = $state<AddressDraft>({
    line1: '',
    line2: '',
    landmark: '',
    city: '',
    state: '',
    pincode: '',
    pin: null,
  });
  let errors = $state<Record<string, string>>({});
  let placing = $state(false);
  let placeError = $state<{ title: string; body?: string } | null>(null);
  let pending = $state<CheckoutAttempt | null>(null);
  let online = $state(true);

  const isDelivery = $derived(cart.cart.orderType === 'delivery');
  const status = $derived(storeStatus(config.store, config.business.timezone));
  const gateRequired = $derived(config.authEnabled && customer.resolved && !customer.user);
  const phoneBlocked = $derived(config.requirePhoneVerification);

  const paymentOptions = $derived.by(() => {
    const opts: RadioOption[] = [];
    const accepted = config.acceptedPaymentMethods;
    if (config.gateways.razorpay.enabled && accepted.includes('razorpay')) {
      opts.push({
        value: 'razorpay',
        label: 'Pay online',
        description: `UPI, cards and netbanking${config.gateways.razorpay.test ? ' · test mode' : ''}`,
      });
    }
    if (config.gateways.dodo.enabled && accepted.includes('dodo')) {
      opts.push({ value: 'dodo', label: 'Pay with card', description: 'Secure hosted checkout' });
    }
    if (accepted.includes('cash')) {
      opts.push({
        value: 'cash',
        label: isDelivery ? 'Pay on delivery' : 'Pay at pickup',
        description: 'Cash or UPI to the restaurant',
      });
    }
    return opts;
  });
  let paymentMethod = $state('');
  $effect(() => {
    if (!paymentOptions.some((o) => o.value === paymentMethod)) {
      paymentMethod = paymentOptions[0]?.value ?? '';
    }
  });

  // The pin for delivery: the chosen saved address's, or the one dropped now.
  const selectedSaved = $derived(addresses.find((a) => a.id === addressId) ?? null);
  const pin = $derived(
    !isDelivery
      ? null
      : selectedSaved
        ? selectedSaved.lat !== null && selectedSaved.lng !== null
          ? { lat: selectedSaved.lat, lng: selectedSaved.lng }
          : null
        : draft.pin,
  );
  $effect(() => {
    const at = pin;
    if (isDelivery) cart.setDeliveryLocation(at);
  });

  const blockers = $derived(cart.quote?.blockers ?? []);
  const blocker = $derived.by(() => {
    if (!online) return 'You’re offline. Reconnect to place your order.';
    if (!config.store.isOpen) return status.closedLabel ?? 'The restaurant is closed right now.';
    if (paymentOptions.length === 0) return 'This restaurant can’t take online orders right now.';
    if (phoneBlocked) return 'Online ordering is unavailable, contact the restaurant.';
    const b = blockers[0];
    if (!b) return null;
    switch (b.code) {
      case 'DELIVERY_OUT_OF_ZONE':
        return 'We don’t deliver to this location yet.';
      case 'DELIVERY_LOCATION_REQUIRED':
        return 'Drop a pin so we can check delivery.';
      case 'BELOW_MINIMUM_ORDER':
        return `Add ${money(Number(b.details.shortBy ?? 0), currency)} more to order.`;
      case 'DELIVERY_BELOW_MINIMUM':
        return `Delivery here needs an order of ${money(Number(b.details.minOrderAmount ?? 0), currency)}.`;
      default:
        return b.message;
    }
  });
  const canPlace = $derived(
    !blocker &&
      !placing &&
      cart.count > 0 &&
      cart.quoteStatus === 'ready' &&
      !!cart.quote?.canPlace &&
      !cart.hasProblems &&
      !!paymentMethod,
  );

  onMount(() => {
    online = navigator.onLine;
    const up = () => (online = true);
    const down = () => (online = false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    void recover();
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  });

  // Prefill and saved addresses once signed in.
  $effect(() => {
    const u = customer.user;
    if (!u) return;
    if (!name) name = u.name;
    if (!email && u.email) email = u.email;
    fetchAddresses(storeClient())
      .then((list) => {
        addresses = list;
        const def = list.find((a) => a.isDefault) ?? list[0];
        if (def && addressId === 'new') addressId = def.id;
      })
      .catch(() => {
        addresses = [];
        placeError = { title: 'Your saved addresses didn’t load', body: 'Enter the address below, or reload the page.' };
      });
  });

  /** ONL-FR-28: an attempt from this or another tab, read uncached by its order. */
  async function recover() {
    const a = attempts.read();
    if (!a?.trackingToken) return;
    try {
      const order = await fetchTrackedOrder(storeClient(), a.trackingToken);
      if (order.isTerminal || ['paid', 'partially_refunded', 'refunded'].includes(order.paymentStatus)) {
        attempts.clear();
        return;
      }
      if (a.razorpay && a.orderId) {
        pending = a;
        await settleRazorpay(a);
        return;
      }
      pending = a;
    } catch {
      /* the tracker link still works; keep the attempt */
      pending = a;
    }
  }

  function validate(): { contact: ReturnType<typeof checkoutContactSchema.parse>; address?: string } | null {
    const next: Record<string, string> = {};
    const c = checkoutContactSchema.safeParse({ name, phone, email });
    if (!c.success) {
      for (const issue of c.error.issues) next[String(issue.path[0])] ??= issue.message;
    }
    let address: string | undefined;
    if (isDelivery) {
      if (selectedSaved) {
        address = addressText(selectedSaved);
        if (!pin) next.pin = 'Add a pin to deliver here.';
      } else {
        const a = indianAddressSchema.safeParse(draft);
        if (!a.success) for (const issue of a.error.issues) next[String(issue.path[0])] ??= issue.message;
        if (!draft.pin) next.pin = 'Drop a pin so we can check delivery.';
        address = addressText({ ...draft, line2: draft.line2 || null, landmark: draft.landmark || null });
      }
    }
    errors = next;
    if (Object.keys(next).length > 0 || !c.success) {
      document.querySelector('[aria-invalid="true"], [role="alert"]')?.scrollIntoView({ block: 'center' });
      return null;
    }
    return { contact: c.data, address };
  }

  async function place() {
    placeError = null;
    if (gateRequired) {
      customer.signInOpen = true;
      return;
    }
    const v = validate();
    if (!v) return;
    const body = {
      items: toOrderItems(cart.cart),
      orderType: cart.cart.orderType ?? 'takeaway',
      customerName: v.contact.name,
      customerPhone: v.contact.phone,
      ...(v.contact.email && { customerEmail: v.contact.email }),
      ...(isDelivery && v.address && { deliveryAddress: v.address }),
      ...(isDelivery && pin && { deliveryLocation: pin }),
      paymentMethod,
      ...(cart.cart.couponCode && { couponCode: cart.cart.couponCode }),
    };
    const payload = JSON.stringify(body);
    const attempt = attemptFor(attempts.read(), payload);
    attempts.write(attempt);
    placing = true;
    try {
      // A signed-in customer's new delivery address is saved with its pin.
      if (customer.user && isDelivery && !selectedSaved && draft.pin) {
        await createAddress(storeClient(), {
          line1: draft.line1,
          line2: draft.line2 || undefined,
          landmark: draft.landmark || undefined,
          city: draft.city,
          state: draft.state,
          pincode: draft.pincode,
          lat: draft.pin.lat,
          lng: draft.pin.lng,
        }).catch(() => undefined);
      }
      const placed = await afterRateLimit(() =>
        checkoutOnline(storeClient(), slug, { ...body, idempotencyKey: attempt.key }),
      );
      const bound: CheckoutAttempt = {
        ...attempt,
        orderId: placed.orderId,
        trackingToken: placed.trackingToken,
        orderNumber: String(placed.dailyNumber ?? placed.orderNumber),
        gateway: paymentMethod as CheckoutAttempt['gateway'],
      };
      attempts.write(bound);
      cart.clear();
      await pay(bound, placed.total);
    } catch (err) {
      placing = false;
      handlePlaceError(err);
    }
  }

  async function pay(a: CheckoutAttempt, total: number) {
    if (!a.orderId || !a.trackingToken) return;
    if (a.gateway === 'cash') {
      attempts.clear();
      await goto(`${trackerPath(a.trackingToken)}?placed=1`);
      return;
    }
    if (a.gateway === 'dodo') {
      const returnUrl = `${window.location.origin}${trackerPath(a.trackingToken)}?return=dodo`;
      try {
        const url = await startDodoCheckout(storeClient(), a.trackingToken, returnUrl);
        if (url) {
          window.location.assign(url);
          return;
        }
      } catch {
        /* fall through to the tracker */
      }
      await goto(`${trackerPath(a.trackingToken)}?payment=failed`);
      return;
    }
    // Razorpay
    placing = true;
    try {
      const rzp = await createRazorpayOrder(storeClient(), slug, {
        orderId: a.orderId,
        amount: total,
        currency,
      });
      const outcome = await payWithRazorpay({
        keyId: config.gateways.razorpay.keyId ?? '',
        razorpayOrderId: rzp.razorpayOrderId,
        amountMinor: rzp.amount,
        currency: rzp.currency,
        businessName: config.business.name,
        orderLabel: `Order ${a.orderNumber ?? ''}`.trim(),
        prefill: { name, contact: phone, ...(email && { email }) },
      });
      if (outcome.kind !== 'paid') {
        pending = a;
        placing = false;
        placeError =
          outcome.kind === 'dismissed'
            ? { title: 'Payment not finished', body: 'Your order is saved. Pay now, or come back to it.' }
            : { title: 'Payment didn’t go through', body: outcome.message };
        return;
      }
      const withResponse: CheckoutAttempt = {
        ...a,
        razorpay: {
          razorpayOrderId: outcome.response.razorpay_order_id,
          paymentId: outcome.response.razorpay_payment_id,
          signature: outcome.response.razorpay_signature,
        },
      };
      // Stored before verify (ONL-FR-34): a reload resumes from here.
      attempts.write(withResponse);
      await settleRazorpay(withResponse);
    } catch (err) {
      placing = false;
      pending = a;
      handlePlaceError(err);
    }
  }

  let confirming = $state(false);

  async function settleRazorpay(a: CheckoutAttempt) {
    if (!a.razorpay || !a.orderId || !a.trackingToken) return;
    confirming = true;
    const token = a.trackingToken;
    try {
      await verifyWithRetry(() =>
        verifyRazorpay(storeClient(), slug, {
          orderId: a.orderId!,
          razorpay_order_id: a.razorpay!.razorpayOrderId,
          razorpay_payment_id: a.razorpay!.paymentId,
          razorpay_signature: a.razorpay!.signature,
        }),
      );
      attempts.clear();
      await goto(`${trackerPath(token)}?paid=1`);
    } catch (err) {
      // Delayed (ONL-FR-34/35): never offer to pay again; the tracker confirms.
      confirming = false;
      placing = false;
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429) {
        attempts.write({ ...a, razorpay: undefined });
        handlePlaceError(err);
        return;
      }
      await goto(`${trackerPath(token)}?return=razorpay`);
    }
  }

  function handlePlaceError(err: unknown) {
    if (!(err instanceof ApiError) || err.status === 0 || err.status >= 500) {
      placeError = { title: 'We couldn’t reach the restaurant', body: 'Check your connection and try again. You won’t be charged twice.' };
      return;
    }
    if (err.status === 401) return; // the sign-in sheet is open; Place retries with the same key
    const d = (err.details ?? {}) as { lineIndex?: number };
    switch (err.code) {
      case 'ORDER_ITEM_INVALID':
        if (typeof d.lineIndex === 'number') cart.requestQuote(0);
        placeError = { title: 'Something in your order changed', body: err.message };
        return;
      case 'ITEM_OUT_OF_STOCK':
        cart.requestQuote(0);
        placeError = { title: 'Something just sold out', body: err.message };
        return;
      case 'PHONE_VERIFICATION_REQUIRED':
        placeError = { title: 'Online ordering is unavailable', body: 'Please contact the restaurant.' };
        return;
      case 'PAYMENT_NOT_APPLIED':
      case 'PAYMENTS_UNAVAILABLE':
        placeError = { title: 'Please contact the restaurant', body: err.message };
        return;
      case 'IDEMPOTENCY_KEY_REUSED':
        attempts.clear();
        placeError = { title: 'Your order changed', body: 'Press Place order again to send it.' };
        return;
      default:
        placeError = { title: 'We couldn’t place your order', body: err.message };
    }
  }

  async function resumePayment() {
    const a = pending ?? attempts.read();
    if (!a?.trackingToken) return;
    try {
      const order = await fetchTrackedOrder(storeClient(), a.trackingToken);
      await pay(a, order.balanceDue || order.pricing.total);
    } catch (err) {
      handlePlaceError(err);
    }
  }

  async function pinSaved(at: { lat: number; lng: number }) {
    // ONL-FR-66: a legacy address gets its pin saved back before any quote.
    if (!selectedSaved) return;
    await updateAddress(storeClient(), selectedSaved.id, { lat: at.lat, lng: at.lng }).catch(() => undefined);
    addresses = addresses.map((x) => (x.id === selectedSaved!.id ? { ...x, lat: at.lat, lng: at.lng } : x));
  }

  function applyCoupon() {
    cart.setCoupon(couponInput);
  }

  const placeLabel = $derived(
    paymentMethod === 'cash' ? 'Place order' : 'Pay now',
  );
</script>

<svelte:head><title>Checkout · {config.business.name}</title></svelte:head>

<div class="min-h-dvh bg-background">
  <StoreHeader
    name={config.business.name}
    logo={config.business.logo}
    status={status.text}
    tone={status.tone}
    back={{ href: menuHref, label: 'Back to the menu' }}
    subtitle="Checkout"
  />

  {#if confirming}
    <main class="mx-auto flex max-w-md flex-col items-center gap-4 px-6 py-20 text-center">
      <Spinner />
      <h2 class="text-xl font-semibold">Confirming your payment…</h2>
      <p class="text-muted-foreground">
        If money left your account, you don’t need to pay again. This can take a few seconds.
      </p>
    </main>
  {:else if cart.count === 0 && !pending}
    <main class="mx-auto flex max-w-md flex-col items-center gap-4 px-6 py-20 text-center">
      <h2 class="text-xl font-semibold">Your cart is empty</h2>
      <p class="text-muted-foreground">Add something from the menu first.</p>
      <Button href={menuHref} size="touch" class="rounded-full">Browse the menu</Button>
    </main>
  {:else}
    <div class="mx-auto grid w-full max-w-[75rem] gap-10 px-5 pt-6 pb-40 lg:grid-cols-[minmax(0,40rem)_22.5rem] lg:justify-between lg:pb-16">
      <main class="flex min-w-0 flex-col divide-y divide-border">
        {#if pending?.trackingToken}
          <section class="pb-6">
            <Alert tone="warning" title={`Order ${pending.orderNumber ?? ''} is waiting for payment`}>
              <p>It stays open for 30 minutes. If money already left your account, don’t pay again.</p>
              {#snippet actions()}
                <Button size="sm" onclick={resumePayment}>Pay now</Button>
                <Button size="sm" variant="outline" href={trackerPath(pending!.trackingToken!)}>View order</Button>
              {/snippet}
            </Alert>
          </section>
        {/if}

        {#if cart.count > 0}
          <section aria-labelledby="order-title" class="pb-6">
            <h2 id="order-title" class="text-lg font-semibold">Your order</h2>
            <CartLines {cart} {currency} compact />
          </section>

          <section aria-labelledby="contact-title" class="py-6">
            <h2 id="contact-title" class="text-lg font-semibold">Your details</h2>
            <div class="mt-4 flex flex-col gap-4">
              <Field.Root invalid={!!errors.name} required>
                <Field.Label>Name</Field.Label>
                <Input bind:value={name} autocomplete="name" class="h-12 text-base" />
                {#if errors.name}<Field.Error message={errors.name} />{/if}
              </Field.Root>
              <Field.Root invalid={!!errors.phone} required>
                <Field.Label>Mobile number</Field.Label>
                <Field.Description>We’ll call if there’s a problem with your order.</Field.Description>
                <div class="flex items-center gap-2">
                  <span class="flex h-12 items-center rounded-xl border border-input bg-muted px-3 text-base text-muted-foreground">+91</span>
                  <Input bind:value={phone} type="tel" inputmode="tel" autocomplete="tel-national" class="h-12 flex-1 text-base" />
                </div>
                {#if errors.phone}<Field.Error message={errors.phone} />{/if}
              </Field.Root>
              <Field.Root invalid={!!errors.email}>
                <Field.Label>Email <span class="font-normal text-muted-foreground">(optional, for the receipt)</span></Field.Label>
                <Input bind:value={email} type="email" autocomplete="email" class="h-12 text-base" />
                {#if errors.email}<Field.Error message={errors.email} />{/if}
              </Field.Root>
            </div>
          </section>

          {#if isDelivery}
            <section aria-labelledby="address-title" class="py-6">
              <h2 id="address-title" class="text-lg font-semibold">Deliver to</h2>
              {#if addresses.length > 0}
                <RadioGroup
                  class="mt-4"
                  variant="card"
                  aria-labelledby="address-title"
                  bind:value={addressId}
                  options={[
                    ...addresses.map((a) => ({
                      value: a.id,
                      label: a.label ?? a.line1,
                      description:
                        a.lat === null ? `${addressText(a)} · Add a pin to deliver here` : addressText(a),
                    })),
                    { value: 'new', label: 'A new address' },
                  ]}
                />
              {/if}
              <div class="mt-4">
                {#if selectedSaved && (selectedSaved.lat === null || selectedSaved.lng === null)}
                  <p class="mb-3 text-sm text-muted-foreground">Drop a pin for this address so we can check delivery.</p>
                  <LocationPicker value={draft.pin} onChange={(at) => (draft = { ...draft, pin: at })} />
                {:else if !selectedSaved}
                  <AddressFields bind:value={draft} {errors} />
                {/if}
              </div>
              {#if selectedSaved && selectedSaved.lat === null}
                <Button
                  variant="outline"
                  class="mt-3 rounded-full"
                  disabled={!draft.pin}
                  onclick={() => draft.pin && pinSaved(draft.pin)}
                >
                  Save the pin
                </Button>
              {/if}
              {#if cart.quote?.delivery}
                <p class="mt-3 text-sm text-muted-foreground">
                  Delivering in {cart.quote.delivery.zoneName ?? 'your area'}{cart.quote.delivery.estimatedMinutes
                    ? ` · about ${cart.quote.delivery.estimatedMinutes} min`
                    : ''}
                </p>
              {/if}
              {#if blockers.some((b) => b.code === 'DELIVERY_OUT_OF_ZONE') && config.orderTypes.includes('takeaway')}
                <Button variant="link" class="mt-1 px-0" onclick={() => cart.setOrderType('takeaway')}>
                  Switch to takeaway instead
                </Button>
              {/if}
            </section>
          {/if}

          <section aria-labelledby="offers-title" class="py-6">
            <h2 id="offers-title" class="text-lg font-semibold">Offers</h2>
            {#if cart.quote?.coupon?.applied}
              <div class="mt-3 flex items-center justify-between gap-3 rounded-2xl bg-success-soft px-4 py-3 text-success-soft-foreground">
                <div>
                  <p class="font-semibold">{cart.quote.coupon.code} applied</p>
                  <p class="text-sm">
                    {cart.quote.coupon.freeDelivery
                      ? 'Free delivery'
                      : `${money(cart.quote.coupon.discountAmount, currency)} saved`}{cart.quote.coupon.checkedAtPlace
                      ? ' · confirmed when you place the order'
                      : ''}
                  </p>
                </div>
                <Button variant="link" size="sm" onclick={() => { couponInput = ''; cart.setCoupon(undefined); }}>Remove</Button>
              </div>
            {:else}
              <Field.Root class="mt-3" invalid={cart.quote?.coupon?.applied === false}>
                <Field.Label class="sr-only">Coupon code</Field.Label>
                <div class="flex gap-2">
                  <Input bind:value={couponInput} placeholder="Enter a coupon code" autocapitalize="characters" class="h-12 flex-1 text-base uppercase placeholder:normal-case" />
                  <Button variant="outline" size="touch" onclick={applyCoupon} disabled={!couponInput.trim()}>Apply</Button>
                </div>
                {#if cart.quote?.coupon && !cart.quote.coupon.applied}
                  <Field.Error message={cart.quote.coupon.reason} />
                {/if}
              </Field.Root>
            {/if}
          </section>

          <section aria-labelledby="pay-title" class="py-6">
            <h2 id="pay-title" class="text-lg font-semibold">Payment</h2>
            {#if paymentOptions.length > 0}
              <RadioGroup class="mt-4" variant="card" aria-labelledby="pay-title" bind:value={paymentMethod} options={paymentOptions} />
            {/if}
          </section>

          <section class="py-6 lg:hidden">
            <BillRows quote={cart.quote} status={cart.quoteStatus} error={cart.quoteError} {currency} showDelivery={isDelivery} onRetry={() => cart.requestQuote(0)} />
          </section>
        {/if}
      </main>

      {#if cart.count > 0}
        <aside class="hidden lg:block">
          <div class="sticky top-6 flex flex-col gap-5 rounded-[1.75rem] border border-border bg-card p-5">
            <BillRows quote={cart.quote} status={cart.quoteStatus} error={cart.quoteError} {currency} showDelivery={isDelivery} onRetry={() => cart.requestQuote(0)} />
            {#if placeError}
              <Alert tone="destructive" title={placeError.title}>{placeError.body}</Alert>
            {:else if blocker}
              <Alert tone="warning">{blocker}</Alert>
            {/if}
            <Button
              size="touch"
              class="h-14 w-full justify-between rounded-full bg-foreground px-6 text-background hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground"
              disabled={!canPlace}
              onclick={place}
            >
              <span class="font-semibold">{placing ? 'Placing…' : placeLabel}</span>
              {#if cart.quote}<span class="tabular-nums">{money(cart.quote.pricing.total, currency)}</span>{/if}
            </Button>
          </div>
        </aside>

        <div class="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur lg:hidden">
          {#if placeError}
            <Alert tone="destructive" title={placeError.title} class="mb-3">{placeError.body}</Alert>
          {:else if blocker}
            <Alert tone="warning" class="mb-3">{blocker}</Alert>
          {/if}
          <Button
            size="touch"
            class="h-14 w-full justify-between rounded-full bg-foreground px-6 text-background hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground"
            disabled={!canPlace}
            onclick={place}
          >
            <span class="font-semibold">{placing ? 'Placing…' : placeLabel}</span>
            <span class="tabular-nums">
              {cart.quote ? money(cart.quote.pricing.total, currency) : 'Total unavailable'}
            </span>
          </Button>
        </div>
      {/if}
    </div>
  {/if}
</div>

<SignInSheet
  open={gateRequired}
  required
  {menuHref}
  businessName={config.business.name}
  googleAvailable={true}
/>
