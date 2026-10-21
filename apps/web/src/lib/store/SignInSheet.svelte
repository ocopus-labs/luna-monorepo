<script lang="ts">
  import { MINIMUM_ACCOUNT_AGE } from '@ocopus/domain/browser';
  import { Alert, Button, Checkbox, Field, Icon, Sheet } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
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
    /** Where the Google round trip lands if this page can't be returned to (the hub and account: `/`). */
    fallbackPath?: string;
  }

  let {
    open = $bindable(false),
    reason = '',
    businessName,
    googleAvailable,
    required = false,
    menuHref,
    fallbackPath,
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
      await signInWithGoogle(
        path,
        fallbackPath ?? storePath(`/order-online/${page.params.slug ?? ''}`),
      );
    } catch {
      error = m.store_signin_google_failed();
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
        {required ? m.store_signin_title_required({ name: businessName }) : m.store_signin_title()}
      </Sheet.Title>
      <Sheet.Description class="text-sm leading-6 text-muted-foreground">
        {reason || m.store_signin_reason_default()}
      </Sheet.Description>
    </Sheet.Header>

    {#if !googleAvailable}
      <Alert tone="warning" class="mt-4">
        {m.store_signin_unavailable()}
      </Alert>
    {:else}
      {#if error}<Alert tone="destructive" class="mt-4">{error}</Alert>{/if}
      <p class="mt-4 text-xs leading-5 text-muted-foreground">
        <RichText text={m.store_signin_notice({ product, link: slot('link') })}>
          {#snippet part()}<a
              href="/privacy"
              target="_blank"
              rel="noopener"
              class="font-medium text-foreground underline underline-offset-2 hover:text-primary"
              >{m.store_account_notice_link()}<span class="sr-only"> {m.store_new_tab()}</span></a
            >{/snippet}
        </RichText>
      </p>
      <Field.Root orientation="horizontal" class="mt-3" required>
        <Checkbox bind:checked={adult} name="adult" />
        <Field.Label class="font-normal"
          >{m.store_account_adult({ age: MINIMUM_ACCOUNT_AGE })}</Field.Label
        >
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
        {busy ? m.store_signin_opening() : m.store_signin_google()}
      </Button>
    {/if}
    {#if required && menuHref}
      <Button variant="ghost" size="touch" class="mt-2 w-full gap-2" href={menuHref}>
        <Icon name="arrow-left" size={20} />
        {m.store_back_to_menu()}
      </Button>
    {/if}
  </Sheet.Content>
</Sheet.Root>
