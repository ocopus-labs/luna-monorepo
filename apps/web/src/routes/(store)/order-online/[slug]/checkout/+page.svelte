<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { storePath } from '$lib/guest-host';
  import {
    Alert,
    Button,
    Field,
    Icon,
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
    checkoutPaymentOptions,
    paysInPerson,
    createRazorpayOrder,
    deliverySpotComplete,
    deliverySpotTitle,
    fetchTrackedOrder,
    payableAfterPlace,
    startDodoCheckout,
    toOrderItems,
    toPresentedError,
    trackerClock,
    trackerPath,
    verifyRazorpay,
    type CheckoutAttempt,
  } from '@ocopus/client-core';
  import { checkoutContactSchema } from '@ocopus/validation';
  import { m } from '@ocopus/i18n/messages';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { guestFieldError, localisePaymentOptions } from '$lib/store/field-error';
  import BillRows from '$lib/store/BillRows.svelte';
  import CartLines from '$lib/store/CartLines.svelte';
  import GuestPrivacyLine from '$lib/store/GuestPrivacyLine.svelte';
  import { guestTrack } from '$lib/store/guest-analytics.svelte';
  import DeliveryCheckLine from '$lib/store/DeliveryCheckLine.svelte';
  import PhoneVerifySheet from '$lib/store/PhoneVerifySheet.svelte';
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
  const { cart, slug, delivery } = store;
  const currency = $derived(config.business.currency);
  const menuHref = storePath(`/order-online/${slug}`);
  const attempts = attemptStore(browserStorage(), `online:${slug}`);

  /** The fixed Place bar's height (below lg), so the page can end below it (QA P3-9). */
  let sendBarHeight = $state(0);
  let name = $state('');
  let phone = $state('');
  let email = $state('');
  let couponInput = $state(cart.cart.couponCode ?? '');
  let phoneSheetOpen = $state(false);
  let errors = $state<Record<string, string>>({});
  let placing = $state(false);
  let placeError = $state<{ title: string; body?: string } | null>(null);
  let pending = $state<CheckoutAttempt | null>(null);
  let online = $state(true);

  const isDelivery = $derived(cart.cart.orderType === 'delivery');
  const status = $derived(storeStatus(config.store, config.business.timezone));
  const gateRequired = $derived(config.authEnabled && customer.resolved && !customer.user);
  const phoneBlocked = $derived(config.requirePhoneVerification);

  /**
   * CX7 (plan §4.12): why "pay on delivery / pickup" is closed for this cart,
   * from the quote (`COD_ABOVE_CAP`, `COD_NEEDS_VERIFIED_PHONE`, ...). The
   * option stays listed, disabled, with the reason, so the guest sees what
   * to do instead.
   */
  const codRefusal = $derived(
    cart.quote?.cod && !cart.quote.cod.available ? cart.quote.cod.reason : null,
  );
  const codWords = $derived.by(() => {
    switch (codRefusal) {
      case 'COD_ABOVE_CAP':
        return m.store_cod_above_cap({
          amount: money(cart.quote?.cod?.codCap ?? config.delivery?.codCap ?? 0, currency),
        });
      case 'COD_NEEDS_VERIFIED_PHONE':
        return m.store_cod_needs_phone();
      case 'COD_FIRST_ORDER_PREPAID':
        return m.store_cod_first_order();
      case 'COD_NOT_AVAILABLE':
        return m.store_cod_off();
      default:
        return null;
    }
  });
  const paymentOptions = $derived<RadioOption[]>(
    localisePaymentOptions(
      checkoutPaymentOptions(config, isDelivery),
      isDelivery,
      !!config.gateways.razorpay.test,
    ).map((o) =>
      paysInPerson(o.value) && codWords ? { ...o, disabled: true, description: codWords } : o,
    ),
  );
  const payable = $derived(paymentOptions.filter((o) => !o.disabled));
  let paymentMethod = $state('');
  $effect(() => {
    if (!payable.some((o) => o.value === paymentMethod)) {
      paymentMethod = payable[0]?.value ?? '';
    }
  });

  // CX7: the pin and address are the "Deliver to" spot the menu and cart share.
  const spot = $derived(delivery.spot);
  const pin = $derived(isDelivery ? (spot?.pin ?? null) : null);
  $effect(() => {
    const at = pin;
    if (isDelivery) cart.setDeliveryLocation(at);
  });

  const blockers = $derived(cart.quote?.blockers ?? []);
  const blocker = $derived.by(() => {
    if (!online) return m.store_checkout_offline_place();
    if (!config.store.isOpen) return status.closedLabel ?? m.store_checkout_closed();
    if (paymentOptions.length === 0) return m.store_checkout_no_payment();
    // Only pay on delivery was offered, and the rules close it for this cart.
    if (payable.length === 0 && codWords) return codWords;
    if (phoneBlocked) return m.store_checkout_phone_blocked();
    const b = blockers[0];
    if (!b) return null;
    switch (b.code) {
      case 'DELIVERY_OUT_OF_ZONE':
        return m.store_checkout_out_of_zone();
      case 'DELIVERY_LOCATION_REQUIRED':
        return m.store_dlv_add_address_first();
      case 'DELIVERY_CLOSED': {
        const next = (b.details as { nextOpenAt?: unknown }).nextOpenAt;
        return typeof next === 'string'
          ? m.store_dlv_closed_until({ time: trackerClock(next, config.business.timezone) })
          : m.store_dlv_closed_now();
      }
      case 'BELOW_MINIMUM_ORDER':
        return m.store_checkout_min_short({
          amount: money(Number(b.details.shortBy ?? 0), currency),
        });
      case 'DELIVERY_BELOW_MINIMUM':
        return m.store_checkout_delivery_min({
          amount: money(Number(b.details.minOrderAmount ?? 0), currency),
        });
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
    guestTrack('guest_checkout_started', { surface: 'online' });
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

  // Prefill once signed in (the address is the "Deliver to" spot, CX7).
  $effect(() => {
    const u = customer.user;
    if (!u) return;
    if (!name) name = u.name;
    if (!email && u.email) email = u.email;
  });

  /** ONL-FR-28: an attempt from this or another tab, read uncached by its order. */
  async function recover() {
    const a = attempts.read();
    if (!a?.trackingToken) return;
    try {
      const order = await fetchTrackedOrder(storeClient(), a.trackingToken);
      if (
        order.isTerminal ||
        ['paid', 'partially_refunded', 'refunded'].includes(order.paymentStatus)
      ) {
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

  function validate(): {
    contact: ReturnType<typeof checkoutContactSchema.parse>;
    address?: string;
  } | null {
    const next: Record<string, string> = {};
    const c = checkoutContactSchema.safeParse({ name, phone, email });
    if (!c.success) {
      for (const issue of c.error.issues)
        next[String(issue.path[0])] ??= guestFieldError(issue.message);
    }
    let address: string | undefined;
    if (isDelivery) {
      if (!spot || !deliverySpotComplete(spot)) next.address = m.store_dlv_add_address_first();
      else
        address = addressText({
          ...spot,
          line2: spot.line2 || null,
          landmark: spot.landmark || null,
        });
    }
    errors = next;
    if (Object.keys(next).length > 0 || !c.success) {
      document
        .querySelector('[aria-invalid="true"], [role="alert"]')
        ?.scrollIntoView({ block: 'center' });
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
      const placed = await afterRateLimit(() =>
        // The checkout language goes on the order (i18n PR 4), not into the
        // retry key: a retry after a language switch is the same checkout.
        checkoutOnline(storeClient(), slug, {
          ...body,
          idempotencyKey: attempt.key,
          locale: i18n.locale,
        }),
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
      guestTrack('guest_order_placed', { surface: 'online', prepaid: !paysInPerson(paymentMethod) });
      // CH-1b: a replayed checkout may be partly paid by now; the API
      // charges (and checks against) the balance due, not the total.
      await pay(bound, await payableAfterPlace(storeClient(), placed));
    } catch (err) {
      placing = false;
      handlePlaceError(err);
    }
  }

  async function pay(a: CheckoutAttempt, total: number) {
    if (!a.orderId || !a.trackingToken) return;
    if (a.gateway && paysInPerson(a.gateway)) {
      attempts.clear();
      await goto(storePath(`${trackerPath(a.trackingToken)}?placed=1`));
      return;
    }
    if (a.gateway === 'dodo') {
      const returnUrl = `${window.location.origin}${storePath(`${trackerPath(a.trackingToken)}?return=dodo`)}`;
      try {
        const url = await startDodoCheckout(storeClient(), a.trackingToken, returnUrl);
        if (url) {
          window.location.assign(url);
          return;
        }
      } catch {
        /* fall through to the tracker */
      }
      await goto(storePath(`${trackerPath(a.trackingToken)}?payment=failed`));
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
        orderLabel: m.store_checkout_order_label({ number: a.orderNumber ?? '' }).trim(),
        prefill: { name, contact: phone, ...(email && { email }) },
      });
      if (outcome.kind !== 'paid') {
        pending = a;
        placing = false;
        placeError =
          outcome.kind === 'dismissed'
            ? {
                title: m.store_checkout_payment_not_finished(),
                body: m.store_checkout_payment_not_finished_body(),
              }
            : { title: m.store_checkout_payment_failed(), body: outcome.message };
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
      await goto(storePath(`${trackerPath(token)}?paid=1`));
    } catch (err) {
      // Delayed (ONL-FR-34/35): never offer to pay again; the tracker confirms.
      confirming = false;
      placing = false;
      if (
        err instanceof ApiError &&
        err.status >= 400 &&
        err.status < 500 &&
        err.status !== 408 &&
        err.status !== 429
      ) {
        attempts.write({ ...a, razorpay: undefined });
        handlePlaceError(err);
        return;
      }
      await goto(storePath(`${trackerPath(token)}?return=razorpay`));
    }
  }

  function handlePlaceError(err: unknown) {
    if (!(err instanceof ApiError) || err.status === 0 || err.status >= 500) {
      placeError = {
        title: m.store_checkout_unreachable(),
        body: m.store_checkout_unreachable_charge_once(),
      };
      return;
    }
    if (err.status === 401) return; // the sign-in sheet is open; Place retries with the same key
    const d = (err.details ?? {}) as { lineIndex?: number };
    switch (err.code) {
      case 'ORDER_ITEM_INVALID':
        if (typeof d.lineIndex === 'number') cart.requestQuote(0);
        placeError = { title: m.store_checkout_changed(), body: toPresentedError(err).message };
        return;
      case 'ITEM_OUT_OF_STOCK':
        cart.requestQuote(0);
        placeError = { title: m.store_checkout_sold_out(), body: toPresentedError(err).message };
        return;
      case 'AGE_CONFIRMATION_REQUIRED':
        // The account's notice + 18+ step (compliance PR-5); Place retries
        // with the same key once it's done.
        customer.noticeRequired = true;
        customer.noticeOpen = true;
        return;
      case 'COD_ABOVE_CAP':
      case 'COD_NEEDS_VERIFIED_PHONE':
      case 'COD_FIRST_ORDER_PREPAID':
      case 'COD_NOT_AVAILABLE':
        // CX7: the rules changed under the guest (another phone typed, a
        // bigger cart): re-price, and say how to pay instead.
        cart.requestQuote(0);
        placeError = { title: m.store_cod_pay_online_title(), body: toPresentedError(err).message };
        return;
      case 'DELIVERY_CLOSED':
        cart.requestQuote(0);
        placeError = { title: m.store_dlv_closed(), body: toPresentedError(err).message };
        return;
      case 'PHONE_VERIFICATION_REQUIRED':
        placeError = {
          title: m.store_checkout_online_off(),
          body: m.store_checkout_contact_restaurant(),
        };
        return;
      case 'PAYMENT_NOT_APPLIED':
      case 'PAYMENTS_UNAVAILABLE':
        placeError = {
          title: m.store_checkout_contact_title(),
          body: toPresentedError(err).message,
        };
        return;
      case 'IDEMPOTENCY_KEY_REUSED':
        attempts.clear();
        placeError = {
          title: m.store_checkout_order_changed(),
          body: m.store_checkout_order_changed_body(),
        };
        return;
      default:
        placeError = {
          title: m.store_checkout_place_failed(),
          body: toPresentedError(err).message,
        };
    }
  }

  async function resumePayment() {
    const a = pending ?? attempts.read();
    if (!a?.trackingToken) return;
    try {
      const order = await fetchTrackedOrder(storeClient(), a.trackingToken);
      await pay(a, order.balanceDue);
    } catch (err) {
      handlePlaceError(err);
    }
  }

  function applyCoupon() {
    cart.setCoupon(couponInput);
  }

  const placeLabel = $derived(
    paysInPerson(paymentMethod) ? m.store_checkout_place() : m.store_checkout_pay_now(),
  );
</script>

<svelte:head><title>{m.store_checkout_title({ name: config.business.name })}</title></svelte:head>

<div class="min-h-dvh bg-background">
  <StoreHeader
    name={config.business.name}
    logo={config.business.logo}
    status={status.text}
    tone={status.tone}
    back={{ href: menuHref, label: m.store_back_to_the_menu() }}
    subtitle={m.store_checkout_subtitle()}
  />

  {#if confirming}
    <main class="mx-auto flex max-w-md flex-col items-center gap-4 px-6 py-20 text-center">
      <Spinner />
      <h2 class="text-xl font-semibold">{m.store_checkout_confirming()}</h2>
      <p class="text-muted-foreground">
        {m.store_checkout_confirming_body()}
      </p>
    </main>
  {:else if cart.count === 0 && !pending}
    <main class="mx-auto flex max-w-md flex-col items-center gap-4 px-6 py-20 text-center">
      <h2 class="text-xl font-semibold">{m.store_cart_empty()}</h2>
      <p class="text-muted-foreground">{m.store_cart_empty_body()}</p>
      <Button href={menuHref} size="touch" class="rounded-full">{m.store_browse_menu()}</Button>
    </main>
  {:else}
    <!-- QA P3-9: below lg the page ends below the Place bar, however tall its notices make it. -->
    <div
      class="mx-auto grid w-full max-w-[75rem] gap-10 px-5 pt-6 pb-[var(--send-bar,10rem)] lg:grid-cols-[minmax(0,40rem)_22.5rem] lg:justify-between lg:pb-16"
      style:--send-bar={sendBarHeight ? `${sendBarHeight + 24}px` : undefined}
    >
      <main class="flex min-w-0 flex-col divide-y divide-border">
        {#if pending?.trackingToken}
          <section class="pb-6">
            <Alert
              tone="warning"
              title={m.store_checkout_waiting_payment({ number: pending.orderNumber ?? '' })}
            >
              <p>{m.store_checkout_waiting_payment_body()}</p>
              {#snippet actions()}
                <Button size="sm" onclick={resumePayment}>{m.store_checkout_pay_now()}</Button>
                <Button
                  size="sm"
                  variant="outline"
                  href={storePath(trackerPath(pending!.trackingToken!))}
                  >{m.store_checkout_view_order()}</Button
                >
              {/snippet}
            </Alert>
          </section>
        {/if}

        {#if cart.count > 0}
          <section aria-labelledby="order-title" class="pb-6">
            <h2 id="order-title" class="text-lg font-semibold">{m.store_your_order()}</h2>
            <CartLines {cart} {currency} compact />
          </section>

          <section aria-labelledby="contact-title" class="py-6">
            <h2 id="contact-title" class="text-lg font-semibold">{m.store_checkout_details()}</h2>
            {#if customer.user && (config.authEnabled || customer.user.phoneVerified)}
              <!-- CX4: who this order is saved to (sign-in at checkout on or off). -->
              <p class="mt-1 text-sm text-muted-foreground" data-testid="checkout-signed-in-as">
                {m.store_checkout_signed_in_as({
                  name: customer.user.name || customer.user.email || '',
                })}
              </p>
            {/if}
            <div class="mt-4 flex flex-col gap-4">
              <Field.Root invalid={!!errors.name} required>
                <Field.Label>{m.store_checkout_name()}</Field.Label>
                <Input bind:value={name} autocomplete="name" class="h-12 text-base" />
                {#if errors.name}<Field.Error message={errors.name} />{/if}
              </Field.Root>
              <Field.Root invalid={!!errors.phone} required>
                <Field.Label>{m.store_checkout_mobile()}</Field.Label>
                <Field.Description>{m.store_checkout_mobile_why()}</Field.Description>
                <div class="flex items-center gap-2">
                  <span
                    class="flex h-12 items-center rounded-xl border border-input bg-muted px-3 text-base text-muted-foreground"
                    >+91</span
                  >
                  <Input
                    bind:value={phone}
                    type="tel"
                    inputmode="tel"
                    autocomplete="tel-national"
                    class="h-12 flex-1 text-base"
                  />
                </div>
                {#if errors.phone}<Field.Error message={errors.phone} />{/if}
              </Field.Root>
              <Field.Root invalid={!!errors.email}>
                <Field.Label
                  >{m.store_checkout_email()}
                  <span class="font-normal text-muted-foreground"
                    >{m.store_checkout_email_hint()}</span
                  ></Field.Label
                >
                <Input
                  bind:value={email}
                  type="email"
                  autocomplete="email"
                  class="h-12 text-base"
                />
                {#if errors.email}<Field.Error message={errors.email} />{/if}
              </Field.Root>
              <GuestPrivacyLine restaurantName={config.business.name} {slug} surface="online" />
            </div>
          </section>

          {#if isDelivery}
            <section aria-labelledby="address-title" class="py-6" data-testid="checkout-delivery">
              <h2 id="address-title" class="text-lg font-semibold">
                {m.store_checkout_deliver_to()}
              </h2>
              {#if spot}
                <div class="mt-4 flex items-start gap-3">
                  <span
                    class="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"
                    ><Icon name="map-point" variant="duotone" size={20} /></span
                  >
                  <div class="min-w-0 flex-1">
                    <p class="font-semibold">{deliverySpotTitle(spot)}</p>
                    <p class="text-sm text-pretty text-muted-foreground">
                      {addressText({
                        ...spot,
                        line2: spot.line2 || null,
                        landmark: spot.landmark || null,
                      })}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    class="shrink-0 rounded-full"
                    onclick={() => (delivery.sheetOpen = true)}
                  >
                    {m.store_dlv_change()}
                  </Button>
                </div>
                <DeliveryCheckLine
                  class="mt-4"
                  check={delivery.check}
                  quote={cart.quote}
                  status={delivery.checkStatus}
                  {currency}
                  timeZone={config.business.timezone}
                  onPickup={config.orderTypes.includes('takeaway')
                    ? () => cart.setOrderType('takeaway')
                    : undefined}
                  onRetry={() => delivery.refresh()}
                />
                {#if !deliverySpotComplete(spot)}
                  <p class="mt-3 text-sm text-destructive" role="alert">
                    {m.store_dlv_finish_address()}
                  </p>
                {/if}
              {:else}
                <Button
                  variant="outline"
                  class="mt-4 h-auto min-h-14 w-full justify-start gap-3 rounded-2xl border-dashed px-4 py-3 text-left"
                  onclick={() => (delivery.sheetOpen = true)}
                  aria-invalid={!!errors.address}
                >
                  <span
                    class="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"
                    ><Icon name="map-point" variant="duotone" size={20} /></span
                  >
                  <span class="flex flex-col">
                    <span class="font-semibold">{m.store_dlv_chip_add()}</span>
                    <span class="text-sm font-normal text-muted-foreground"
                      >{m.store_dlv_chip_add_help()}</span
                    >
                  </span>
                </Button>
              {/if}
              {#if errors.address}<p class="mt-2 text-sm text-destructive" role="alert">
                  {errors.address}
                </p>{/if}
            </section>
          {/if}

          <section aria-labelledby="offers-title" class="py-6">
            <h2 id="offers-title" class="text-lg font-semibold">{m.store_checkout_offers()}</h2>
            {#if cart.quote?.coupon?.applied}
              <div
                class="mt-3 flex items-center justify-between gap-3 rounded-2xl bg-success-soft px-4 py-3 text-success-soft-foreground"
              >
                <div>
                  <p class="font-semibold">
                    {m.store_checkout_coupon_applied({ code: cart.quote.coupon.code })}
                  </p>
                  <p class="text-sm">
                    {cart.quote.coupon.freeDelivery
                      ? m.store_checkout_free_delivery()
                      : m.store_checkout_saved({
                          amount: money(cart.quote.coupon.discountAmount, currency),
                        })}{cart.quote.coupon.checkedAtPlace
                      ? ` · ${m.store_checkout_coupon_at_place()}`
                      : ''}
                  </p>
                </div>
                <Button
                  variant="link"
                  size="sm"
                  onclick={() => {
                    couponInput = '';
                    cart.setCoupon(undefined);
                  }}>{m.common_remove()}</Button
                >
              </div>
            {:else}
              <Field.Root class="mt-3" invalid={cart.quote?.coupon?.applied === false}>
                <Field.Label class="sr-only">{m.store_checkout_coupon_label()}</Field.Label>
                <div class="flex gap-2">
                  <Input
                    bind:value={couponInput}
                    placeholder={m.store_checkout_coupon_placeholder()}
                    autocapitalize="characters"
                    class="h-12 flex-1 text-base uppercase placeholder:normal-case"
                  />
                  <Button
                    variant="outline"
                    size="touch"
                    onclick={applyCoupon}
                    disabled={!couponInput.trim()}>{m.common_apply()}</Button
                  >
                </div>
                {#if cart.quote?.coupon && !cart.quote.coupon.applied}
                  <Field.Error message={cart.quote.coupon.reason} />
                {/if}
              </Field.Root>
            {/if}
          </section>

          <section aria-labelledby="pay-title" class="py-6">
            <h2 id="pay-title" class="text-lg font-semibold">{m.store_checkout_payment()}</h2>
            {#if paymentOptions.length > 0}
              <RadioGroup
                class="mt-4"
                variant="card"
                aria-labelledby="pay-title"
                bind:value={paymentMethod}
                options={paymentOptions}
              />
            {/if}
            {#if codRefusal === 'COD_NEEDS_VERIFIED_PHONE' && isDelivery}
              <!-- CX7: the way to pay on delivery, in place. -->
              <div class="mt-4" data-testid="cod-verify">
                <Alert tone="info">
                  {!customer.user
                    ? m.store_cod_sign_in_first()
                    : config.phoneSignIn
                      ? m.store_cod_verify_body()
                      : m.store_cod_verify_unavailable()}
                  {#snippet actions()}
                    {#if !customer.user}
                      <Button
                        variant="outline"
                        size="sm"
                        onclick={() => (customer.signInOpen = true)}
                      >
                        {m.store_cod_sign_in()}
                      </Button>
                    {:else if config.phoneSignIn}
                      <Button variant="outline" size="sm" onclick={() => (phoneSheetOpen = true)}>
                        <Icon name="phone" size={16} />
                        {m.store_cod_verify_phone()}
                      </Button>
                    {/if}
                  {/snippet}
                </Alert>
              </div>
            {/if}
          </section>

          <section class="py-6 lg:hidden">
            <BillRows
              quote={cart.quote}
              status={cart.quoteStatus}
              error={cart.quoteError}
              {currency}
              showDelivery={isDelivery}
              onRetry={() => cart.requestQuote(0)}
            />
          </section>
        {/if}
      </main>

      {#if cart.count > 0}
        <aside class="hidden lg:block">
          <div
            class="sticky top-6 flex flex-col gap-5 rounded-[1.75rem] border border-border bg-card p-5"
          >
            <BillRows
              quote={cart.quote}
              status={cart.quoteStatus}
              error={cart.quoteError}
              {currency}
              showDelivery={isDelivery}
              onRetry={() => cart.requestQuote(0)}
            />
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
              <span class="font-semibold">{placing ? m.store_checkout_placing() : placeLabel}</span>
              {#if cart.quote}<span class="tabular-nums"
                  >{money(cart.quote.pricing.total, currency)}</span
                >{/if}
            </Button>
          </div>
        </aside>

        <div
          bind:clientHeight={sendBarHeight}
          data-send-bar
          class="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur lg:hidden"
        >
          {#if placeError}
            <Alert tone="destructive" title={placeError.title} class="mb-3">{placeError.body}</Alert
            >
          {:else if blocker}
            <Alert tone="warning" class="mb-3">{blocker}</Alert>
          {/if}
          <Button
            size="touch"
            class="h-14 w-full justify-between rounded-full bg-foreground px-6 text-background hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground"
            disabled={!canPlace}
            onclick={place}
          >
            <span class="font-semibold">{placing ? m.store_checkout_placing() : placeLabel}</span>
            <span class="tabular-nums">
              {cart.quote ? money(cart.quote.pricing.total, currency) : m.store_bill_unavailable()}
            </span>
          </Button>
        </div>
      {/if}
    </div>
  {/if}
</div>

<PhoneVerifySheet
  bind:open={phoneSheetOpen}
  initialPhone={phone}
  onVerified={(p) => {
    phone = p;
    cart.requestQuote(0);
  }}
/>

<SignInSheet
  open={gateRequired}
  required
  {menuHref}
  businessName={config.business.name}
  googleAvailable={true}
/>
