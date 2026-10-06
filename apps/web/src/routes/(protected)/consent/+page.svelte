<script lang="ts">
  import Check from '@lucide/svelte/icons/check';
  import {
    recordConsent,
    safeReturnTo,
    toPresentedError,
    type PresentedError,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Button, Checkbox, Field } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { CONSENT_VERSION, browserStaffClient, signOutEverywhere } from '$lib/session/staff';
  import Brand from '$lib/shell/Brand.svelte';
  import type { PageProps } from './$types';

  // PRD 01 AUTH-FR-30: held here until essential and data-processing consent
  // exist for the current policy (Google sign-ups and older accounts).
  let { data }: PageProps = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;
  const queryClient = useQueryClient();
  let marketing = $state(false);
  let saving = $state(false);
  let signingOut = $state(false);
  let failure = $state<PresentedError | null>(null);

  async function accept() {
    saving = true;
    failure = null;
    try {
      await recordConsent(browserStaffClient(), {
        version: CONSENT_VERSION,
        consents: [
          { type: 'essential', granted: true },
          { type: 'data_processing', granted: true },
          { type: 'marketing', granted: marketing },
        ],
      });
      await goto(safeReturnTo(page.url.searchParams.get('returnTo')), {
        invalidateAll: true,
        replaceState: true,
      });
    } catch (error) {
      failure = toPresentedError(error);
      saving = false;
    }
  }

  async function signOut() {
    signingOut = true;
    await signOutEverywhere(queryClient).catch(() => (signingOut = false));
  }
</script>

<svelte:head><title>Before you continue · {appName}</title></svelte:head>

<div class="flex min-h-dvh flex-col bg-background px-6 py-6 sm:px-10 sm:py-8">
  <Brand name={appName} />
  <main class="flex flex-1 items-start justify-center pt-12 sm:items-center sm:pt-0">
    <section
      aria-labelledby="consent-title"
      class="flex w-full max-w-lg flex-col rounded-2xl border bg-card shadow-xs"
    >
      <div class="flex flex-col gap-2 px-6 pt-6 sm:px-8 sm:pt-8">
        <h1 id="consent-title" class="text-2xl font-semibold tracking-tight text-foreground">
          One thing before you start
        </h1>
        <p class="text-sm leading-6 text-pretty text-muted-foreground">
          To run your account we need your agreement to our
          <a href="/terms" class="font-medium text-primary underline-offset-4 hover:underline"
            >Terms</a
          >
          and
          <a href="/privacy" class="font-medium text-primary underline-offset-4 hover:underline"
            >Privacy Policy</a
          >. In short, you let us:
        </p>
      </div>
      <ul class="mx-6 mt-5 flex flex-col divide-y rounded-xl border sm:mx-8">
        <li class="flex items-start gap-3 px-4 py-3">
          <Check class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          <span class="text-sm text-foreground">Store your account and business data securely</span>
        </li>
        <li class="flex items-start gap-3 px-4 py-3">
          <Check class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          <span class="text-sm text-foreground"
            >Process it to run the service: orders, bills, GST and reports</span
          >
        </li>
      </ul>
      <div class="flex flex-col gap-4 px-6 py-5 sm:px-8">
        {#if failure}<Alert tone="destructive">{failure.message}</Alert>{/if}
        <Field.Root orientation="horizontal">
          <Checkbox bind:checked={marketing} name="marketing" />
          <Field.Label class="font-normal"
            >Also send me product news, about once a month</Field.Label
          >
        </Field.Root>
        <p class="text-xs text-muted-foreground">
          Signed in as {data.user.email}. You can change optional choices any time in Account
          settings.
        </p>
      </div>
      <div
        class="flex flex-col-reverse gap-2 border-t px-6 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-8"
      >
        <Button variant="ghost" loading={signingOut} onclick={signOut}>Sign out</Button>
        <Button loading={saving} onclick={accept}
          >{saving ? 'Saving…' : 'Agree and continue'}</Button
        >
      </div>
    </section>
  </main>
</div>
