<script lang="ts">
  import { MINIMUM_ACCOUNT_AGE } from '@ocopus/domain/browser';
  import { Alert, Button, Checkbox, Field, Icon, Sheet } from '@ocopus/ui';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { storePath } from '$lib/guest-host';
  import { holdNoticeAcceptance, signInWithGoogle } from './customer.svelte';

  /**
   * Customer sign-in in place (ONL-FR-16, -17, -20): Google only at launch
   * (phone OTP is deferred with SMS). Opens over the page and returns to the
   * same path after the Google round trip; the cart is in local storage, so
   * it survives. `required` = the checkout gate (not dismissible except
   * "Back to menu").
   */
  interface Props {
    open: boolean;
    reason?: string;
    businessName: string;
    googleAvailable: boolean;
    required?: boolean;
    menuHref?: string;
  }

  let {
    open = $bindable(false),
    reason = '',
    businessName,
    googleAvailable,
    required = false,
    menuHref,
  }: Props = $props();

  let busy = $state(false);
  let error = $state<string | null>(null);
  // Compliance PR-5: an account is for adults only (DPDP s.9); the box is
  // ticked against the notice linked above it and recorded after sign-in.
  let adult = $state(false);
  const product = publicEnv().PUBLIC_APP_NAME;

  async function google() {
    if (!adult) return;
    busy = true;
    error = null;
    holdNoticeAcceptance();
    try {
      const path = page.url.pathname + page.url.search;
      await signInWithGoogle(path, storePath(`/order-online/${page.params.slug ?? ''}`));
    } catch {
      error = 'Google sign-in isn’t available right now. Try again in a moment.';
      busy = false;
    }
  }
</script>

<Sheet.Root
  bind:open
  onOpenChange={(next) => {
    if (!next && required) open = true;
  }}
>
  <Sheet.Content
    side="bottom"
    showClose={!required}
    class="rounded-t-[1.75rem] px-5 pt-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] md:inset-x-auto md:left-1/2 md:w-[min(28rem,calc(100%-3rem))] md:-translate-x-1/2"
  >
    <Sheet.Header class="items-start text-left">
      <Sheet.Title class="text-xl font-semibold">
        {required ? `Sign in to order from ${businessName}` : 'Sign in'}
      </Sheet.Title>
      <Sheet.Description class="text-sm leading-6 text-muted-foreground">
        {reason || 'Track your orders, reorder in a tap and collect points.'}
      </Sheet.Description>
    </Sheet.Header>

    {#if !googleAvailable}
      <Alert tone="warning" class="mt-4">
        Online ordering is unavailable right now. Please contact the restaurant.
      </Alert>
    {:else}
      {#if error}<Alert tone="destructive" class="mt-4">{error}</Alert>{/if}
      <p class="mt-4 text-xs leading-5 text-muted-foreground">
        Signing in creates a {product} account that keeps your name, email and orders across restaurants.
        See the
        <a
          href="/privacy"
          target="_blank"
          rel="noopener"
          class="font-medium text-foreground underline underline-offset-2 hover:text-primary"
          >privacy notice<span class="sr-only"> (opens in a new tab)</span></a
        >.
      </p>
      <Field.Root orientation="horizontal" class="mt-3" required>
        <Checkbox bind:checked={adult} name="adult" />
        <Field.Label class="font-normal">I am {MINIMUM_ACCOUNT_AGE} or older</Field.Label>
      </Field.Root>
      <Button
        size="touch"
        variant="outline"
        class="mt-5 h-14 w-full gap-3 rounded-full text-base font-semibold"
        disabled={busy || !adult}
        onclick={google}
      >
        <svg viewBox="0 0 24 24" class="size-5" aria-hidden="true">
          <path
            fill="currentColor"
            d="M21.35 11.1H12v2.98h5.35c-.23 1.4-1.66 4.1-5.35 4.1-3.22 0-5.85-2.67-5.85-5.96S8.78 6.26 12 6.26c1.83 0 3.06.78 3.76 1.45l2.56-2.47C16.68 3.7 14.55 2.75 12 2.75 6.9 2.75 2.75 6.9 2.75 12S6.9 21.25 12 21.25c5.34 0 8.88-3.75 8.88-9.04 0-.6-.07-1.06-.15-1.51Z"
          />
        </svg>
        {busy ? 'Opening Google…' : 'Continue with Google'}
      </Button>
    {/if}
    {#if required && menuHref}
      <Button variant="ghost" size="touch" class="mt-2 w-full gap-2" href={menuHref}>
        <Icon name="arrow-left" size={20} /> Back to menu
      </Button>
    {/if}
  </Sheet.Content>
</Sheet.Root>
