<script lang="ts">
  import {
    mandateCopy,
    rupees,
    toPresentedError,
    type AutopayGateway,
    type RazorpayCheckoutSession,
    type RazorpaySubscriptionResponse,
  } from '@ocopus/client-core';
  import { Alert, Button, Dialog, Icon, Spinner } from '@ocopus/ui';
  import { AUTOPAY_DECLINED, approveAutopay } from './autopay';

  /**
   * The step before Razorpay opens (WEB-RZP-01/-02): what the owner is about
   * to approve, in the words RBI's e-mandate rules need (amount incl. GST,
   * how often, first debit), then Checkout.js, then the confirm call. The
   * plan itself changes only when Razorpay confirms; the page then goes to
   * the result screen, which waits for that.
   *
   * With the fake gateway (e2e, `BILLING_GATEWAY=fake`) the Razorpay window
   * is replaced by an approve/decline panel that posts the fake's
   * pre-signed response through the same confirm call.
   */
  interface Props {
    open: boolean;
    gateway: AutopayGateway;
    session: RazorpayCheckoutSession | null;
    businessName: string;
    appName: string;
    /** Fallback only; the rate is read from the session's own amounts. */
    gstRatePercent: number;
    /** Verify with the server, then move on (result page). */
    onApproved: (response: RazorpaySubscriptionResponse) => Promise<void>;
    /** Test hook for screenshots: open in a given step. */
    initialStep?: Step;
  }

  type Step = 'review' | 'waiting' | 'test-approval' | 'confirming' | 'failed' | 'unverified';

  let {
    open = $bindable(false),
    gateway,
    session,
    businessName,
    appName,
    gstRatePercent,
    onApproved,
    initialStep = 'review',
  }: Props = $props();

  let step = $state<Step>('review');
  let failure = $state<string | null>(null);
  let fallbackUrl = $state<string | null>(null);
  /**
   * True while Checkout.js is showing. A modal dialog sets
   * `pointer-events: none` on <body>, and Razorpay mounts its window inside
   * <body>, so the window can't be clicked while ours is open. Hide ours
   * for that time (the parent's `open` stays true, so nothing resets).
   */
  let handedOff = $state(false);

  $effect(() => {
    if (open) {
      step = initialStep;
      failure = initialStep === 'failed' ? AUTOPAY_DECLINED : null;
      fallbackUrl = null;
    }
  });

  /** The rate the server's amounts were built with (never a client guess). */
  const rate = $derived(
    session && session.pricePaise > 0
      ? Math.round((session.taxPaise / session.pricePaise) * 100)
      : gstRatePercent,
  );
  const copy = $derived(session ? mandateCopy(session, rate) : null);
  const busy = $derived(step === 'waiting' || step === 'confirming');

  async function confirm(response: RazorpaySubscriptionResponse) {
    step = 'confirming';
    // Razorpay already holds the mandate: whatever our check says, the
    // result page waits for Razorpay's word (never shown as a decline).
    try {
      await onApproved(response);
      open = false;
    } catch (error) {
      // We couldn't verify it (never shown as a bank decline, never retried).
      failure = toPresentedError(error).message;
      step = 'unverified';
    }
  }

  async function begin() {
    if (!session) return;
    failure = null;
    fallbackUrl = null;
    if (gateway === 'fake') {
      step = 'test-approval';
      return;
    }
    step = 'waiting';
    handedOff = true;
    const outcome = await approveAutopay({ session, businessName, appName }).finally(() => {
      handedOff = false;
    });
    if (outcome.kind === 'approved') return confirm(outcome.response);
    if (outcome.kind === 'dismissed') {
      step = 'review';
      return;
    }
    failure = outcome.message;
    fallbackUrl = outcome.fallbackUrl;
    step = 'failed';
  }

  function approveTest() {
    const auth = session?.fakeAuthorization;
    if (!session || !auth) return;
    void confirm({
      razorpay_payment_id: auth.paymentId,
      razorpay_subscription_id: session.subscriptionId,
      razorpay_signature: auth.signature,
    });
  }

  function declineTest() {
    failure = AUTOPAY_DECLINED;
    step = 'failed';
  }
</script>

<Dialog.Root
  open={open && !handedOff}
  onOpenChange={(next) => {
    if (!next && !handedOff) open = false;
  }}
>
  <!-- While Razorpay's window is open its iframe needs the focus. -->
  <Dialog.Content
    trapFocus={step !== 'waiting'}
    showClose={!busy}
    interactOutsideBehavior={busy ? 'ignore' : 'close'}
    escapeKeydownBehavior={busy ? 'ignore' : 'close'}
  >
    {#if session && copy}
      <Dialog.Header>
        <Dialog.Title>
          {#if step === 'failed'}
            AutoPay wasn’t approved
          {:else if step === 'unverified'}
            We couldn’t confirm that approval
          {:else}
            {session.planName} for {businessName}
          {/if}
        </Dialog.Title>
        <Dialog.Description>
          {#if step === 'failed' || step === 'unverified'}
            {businessName} stays on its current plan unless Razorpay confirms the payment.
          {:else}
            {copy.approval}
          {/if}
        </Dialog.Description>
      </Dialog.Header>

      {#if step === 'review' || step === 'failed'}
        <dl class="flex flex-col divide-y border-y text-sm" aria-label="What you’re approving">
          <div class="flex items-baseline justify-between gap-4 py-3">
            <dt class="text-muted-foreground">{session.planName} plan</dt>
            <dd class="tabular-nums">{rupees(session.pricePaise)}</dd>
          </div>
          <div class="flex items-baseline justify-between gap-4 py-3">
            <dt class="text-muted-foreground">GST {rate}%</dt>
            <dd class="tabular-nums">{rupees(session.taxPaise)}</dd>
          </div>
          <div class="flex items-baseline justify-between gap-4 py-3">
            <dt class="font-medium text-foreground">
              AutoPay, {session.interval === 'year' ? 'every year' : 'every month'}
            </dt>
            <dd class="font-semibold tabular-nums">{rupees(session.amountPaise)}</dd>
          </div>
          <div class="flex items-baseline justify-between gap-4 py-3">
            <dt class="text-muted-foreground">Starts</dt>
            <dd>{copy.firstDebit}</dd>
          </div>
        </dl>
        <p class="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
          <Icon name="lock" size={16} class="mt-0.5 shrink-0" />
          Pay with UPI AutoPay or a card through Razorpay. A GST tax invoice is emailed after each debit.
        </p>
      {/if}

      {#if (step === 'failed' || step === 'unverified') && failure}
        <Alert tone="destructive">{failure}</Alert>
      {/if}

      {#if step === 'waiting' || step === 'confirming'}
        <div class="flex items-center gap-3 border-y py-5 text-sm" role="status" aria-live="polite">
          <Spinner label={null} />
          <span>
            {step === 'waiting'
              ? 'Finish in the Razorpay window. Approve the AutoPay in your UPI app or with your card’s OTP.'
              : 'Confirming your approval…'}
          </span>
        </div>
      {/if}

      {#if step === 'test-approval'}
        <div
          class="flex flex-col gap-3 border-y py-4 text-sm"
          role="group"
          aria-label="Test approval"
        >
          <p class="flex items-start gap-2 text-muted-foreground">
            <Icon name="security" size={16} class="mt-0.5 shrink-0" />
            Test mode: no real payment. Answer as the bank or UPI app would.
          </p>
          <p class="font-medium text-foreground tabular-nums">
            AutoPay {copy.recurring} · {copy.firstDebit}
          </p>
        </div>
      {/if}

      <Dialog.Footer>
        {#if step === 'unverified'}
          <Button onclick={() => (open = false)}>Close</Button>
        {:else if step === 'test-approval'}
          <Button variant="outline" onclick={declineTest}>Decline</Button>
          <Button onclick={approveTest}>Approve AutoPay</Button>
        {:else if step === 'failed'}
          <Button variant="outline" onclick={() => (open = false)}>Close</Button>
          {#if fallbackUrl}
            <Button variant="outline" href={fallbackUrl}>
              Continue on Razorpay <Icon name="arrow-up-right" size={16} />
            </Button>
          {/if}
          <Button onclick={begin}><Icon name="refresh" size={16} /> Try again</Button>
        {:else}
          {#if step === 'review' && gateway !== 'fake' && session.shortUrl}
            <Button variant="ghost" href={session.shortUrl}>
              Use Razorpay’s page <Icon name="arrow-up-right" size={16} />
            </Button>
          {/if}
          <Button variant="outline" disabled={busy} onclick={() => (open = false)}>Not now</Button>
          <Button loading={busy} onclick={begin}>
            {step === 'confirming'
              ? 'Confirming…'
              : busy
                ? 'Waiting…'
                : `Approve ${rupees(session.amountPaise)} AutoPay`}
          </Button>
        {/if}
      </Dialog.Footer>
    {/if}
  </Dialog.Content>
</Dialog.Root>
