<script lang="ts">
  import {
    ApiError,
    confirmUnsubscribe,
    toPresentedError,
    type UnsubscribeView,
  } from '@ocopus/client-core';
  import { Alert, Button, Icon, Img } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import { invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import { storeClient } from '$lib/store/customer.svelte';
  import type { PageData } from './$types';

  /**
   * Unsubscribe (customers-brief §5.8): plain, in the business's palette, no
   * sign-in. Says whose address and which business, then one button. The
   * action is idempotent: a second visit says "already". A bad link says only
   * that it isn't valid. Receipts and order updates are not marketing, so
   * they keep coming.
   */
  let { data }: { data: PageData } = $props();
  const token = page.params.token ?? '';

  // svelte-ignore state_referenced_locally
  let view = $state<UnsubscribeView | null>(data.view);
  // svelte-ignore state_referenced_locally
  let outcome = $state<'confirm' | 'done' | 'already' | 'invalid'>(
    data.invalid ? 'invalid' : data.view?.state === 'unsubscribed' ? 'already' : 'confirm',
  );
  let busy = $state(false);
  // svelte-ignore state_referenced_locally
  let error = $state<string | null>(
    data.failed ? 'We couldn’t load this page. Try again in a moment.' : null,
  );

  async function unsubscribe() {
    if (busy) return;
    busy = true;
    error = null;
    try {
      const r = await confirmUnsubscribe(storeClient(), token);
      outcome = r.alreadyUnsubscribed ? 'already' : 'done';
      if (view)
        view = { ...view, emailMasked: r.emailMasked || view.emailMasked, state: 'unsubscribed' };
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) outcome = 'invalid';
      else error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }

  const business = $derived(view?.businessName ?? '');
  const who = $derived(view?.emailMasked ? view.emailMasked : 'your address');
</script>

<svelte:head>
  <title>{outcome === 'invalid' ? 'Link not valid' : `Unsubscribe · ${business}`}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<main class="flex min-h-dvh flex-col bg-background">
  <div class="h-1.5 w-full bg-primary" aria-hidden="true"></div>
  <div class="mx-auto flex w-full max-w-md flex-1 flex-col gap-8 px-6 py-14 sm:py-20">
    {#if view}
      <div class="flex items-center gap-3">
        <Img
          image={cloudImage(view.logoUrl, 'logo')}
          loading="eager"
          class="size-10 rounded-lg object-cover"
        >
          {#snippet fallback()}
            <span
              class="flex size-10 items-center justify-center rounded-lg bg-primary text-base font-semibold text-primary-foreground"
              aria-hidden="true">{business.slice(0, 1).toUpperCase()}</span
            >
          {/snippet}
        </Img>
        <span class="text-base font-semibold tracking-tight text-foreground">{business}</span>
      </div>
    {/if}

    {#if outcome === 'invalid'}
      <section class="flex flex-col gap-3" aria-labelledby="h">
        <span
          class="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground"
        >
          <Icon name="error" variant="duotone" size={24} />
        </span>
        <h1 id="h" class="text-2xl font-semibold tracking-tight text-foreground">
          This link isn’t valid
        </h1>
        <p class="text-[0.9375rem] leading-7 text-muted-foreground">
          It may be incomplete. Open the unsubscribe link from the email again, or ask the business
          to stop sending you offers.
        </p>
      </section>
    {:else if outcome === 'done' || outcome === 'already'}
      <section class="flex flex-col gap-3" aria-labelledby="h" aria-live="polite">
        <span
          class="flex size-11 items-center justify-center rounded-xl bg-success-soft text-success-soft-foreground"
        >
          <Icon name="check-circle" variant="duotone" size={24} />
        </span>
        <h1 id="h" class="text-2xl font-semibold tracking-tight text-foreground">
          {outcome === 'done' ? 'You’re unsubscribed' : 'You’re already unsubscribed'}
        </h1>
        <p class="text-[0.9375rem] leading-7 text-muted-foreground">
          {business} won’t send marketing emails to {who} any more. You’ll still get receipts and order
          updates.
        </p>
      </section>
    {:else}
      <section class="flex flex-col gap-6" aria-labelledby="h">
        <div class="flex flex-col gap-3">
          <h1 id="h" class="text-2xl font-semibold tracking-tight text-foreground">
            Unsubscribe from {business}
          </h1>
          <p class="text-[0.9375rem] leading-7 text-muted-foreground">
            You’re unsubscribing <span class="font-medium text-foreground">{who}</span> from
            marketing emails from {business}.
          </p>
        </div>
        {#if error}<Alert tone="destructive" title="That didn’t work">{error}</Alert>{/if}
        {#if !view && error}
          <Button variant="outline" class="self-start" onclick={() => invalidateAll()}
            >Try again</Button
          >
        {/if}
        <Button size="lg" class="self-start" onclick={unsubscribe} disabled={busy || !view}
          >{busy ? 'Unsubscribing…' : 'Unsubscribe'}</Button
        >
        <p class="text-sm leading-6 text-muted-foreground">
          Receipts and order updates aren’t marketing and will still reach you.
        </p>
      </section>
    {/if}
  </div>
</main>
