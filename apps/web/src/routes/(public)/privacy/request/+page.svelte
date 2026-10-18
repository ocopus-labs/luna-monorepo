<script lang="ts">
  import {
    ApiError,
    formatDate,
    submitPrivacyRequest,
    toPresentedError,
    verifyPrivacyRequest,
    type PrivacyRequestVerified,
  } from '@ocopus/client-core';
  import { DSR_KIND_LABELS, DSR_PUBLIC_KINDS, type DsrKind } from '@ocopus/domain/browser';
  import { Alert, Button, Checkbox, Field, Input, OtpInput, Select, Textarea } from '@ocopus/ui';
  import { tick } from 'svelte';
  import { page } from '$app/state';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { publicTrackerClient } from '$lib/display/public-client';
  import { publicEnv } from '$lib/env';

  /**
   * The public privacy request form (compliance PR-4, DPDP s.11-13, GDPR
   * Art. 12-17). For anyone without an account: a restaurant's guest, a
   * former employee, anyone whose data Luna or a restaurant on it holds. We
   * check the address with a code before anyone sees the request; then it
   * goes to the restaurant it names (the restaurant holds the data and
   * answers) or to our Grievance Officer, and the clock starts.
   */
  const env = publicEnv();
  const client = publicTrackerClient();

  type Step = 'form' | 'code' | 'done';
  let step = $state<Step>('form');

  let email = $state('');
  let name = $state('');
  let kind = $state<DsrKind>('access');
  let restaurant = $state(page.url.searchParams.get('restaurant') ?? '');
  let message = $state('');
  let inEuOrUk = $state(false);
  let website = $state('');
  let errors = $state<Record<string, string>>({});
  let failure = $state<string | null>(null);
  let busy = $state(false);

  let requestId = $state('');
  let code = $state('');
  let codeError = $state<string | null>(null);
  let result = $state<PrivacyRequestVerified | null>(null);
  let codeHeading = $state<HTMLElement | null>(null);
  let doneHeading = $state<HTMLElement | null>(null);

  const kindOptions = DSR_PUBLIC_KINDS.map((k) => ({
    value: k,
    label: {
      access: 'A copy of my data',
      correction: 'Correct my data',
      erasure: 'Erase my data',
      grievance: 'A complaint about how my data was handled',
      nomination: DSR_KIND_LABELS.nomination,
    }[k],
  }));

  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  async function send(event: SubmitEvent) {
    event.preventDefault();
    const e: Record<string, string> = {};
    if (!EMAIL.test(email.trim())) e.email = 'Enter the email address we should answer.';
    if (message.trim().length < 10) e.message = 'Tell us what you’d like, in a sentence or two.';
    errors = e;
    if (Object.keys(e).length) {
      await tick();
      document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    busy = true;
    failure = null;
    try {
      const r = await submitPrivacyRequest(client, {
        email: email.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
        kind,
        message: message.trim(),
        ...(restaurant.trim() ? { restaurant: restaurant.trim() } : {}),
        inEuOrUk,
        ...(website ? { website } : {}),
      });
      requestId = r.requestId;
      step = 'code';
      await tick();
      codeHeading?.focus();
    } catch (err) {
      const p = toPresentedError(err);
      failure =
        p.kind === 'rate-limited'
          ? 'Too many requests from here. Try again in a little while.'
          : p.message;
    } finally {
      busy = false;
    }
  }

  async function verify() {
    if (!/^\d{6}$/.test(code)) {
      codeError = 'Enter the 6 digits from the email.';
      return;
    }
    busy = true;
    codeError = null;
    try {
      result = await verifyPrivacyRequest(client, requestId, code);
      step = 'done';
      await tick();
      doneHeading?.focus();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 410 || err.status === 404)) {
        codeError = 'This code has expired. Send the form again for a new one.';
      } else {
        codeError = toPresentedError(err).message;
      }
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>Privacy request · {env.PUBLIC_APP_NAME}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<main class="mx-auto flex min-h-dvh w-full max-w-[36rem] flex-col gap-8 px-5 py-12">
  <header class="flex flex-col gap-2">
    <p class="text-sm text-muted-foreground">{env.PUBLIC_APP_NAME} privacy</p>
    <h1 class="text-2xl font-semibold tracking-tight text-foreground">Ask about your data</h1>
    <p class="text-sm leading-6 text-pretty text-muted-foreground">
      Ask for a copy of your data, to correct or erase it, or tell us about a problem. If it’s about
      a restaurant that uses {env.PUBLIC_APP_NAME}, name it: the restaurant holds your details and
      answers you, and we make sure it does on time. Otherwise our Grievance Officer answers. You’ll
      have an answer within 90 days, or a month if you’re in the EU or UK.
    </p>
  </header>

  {#if step === 'form'}
    <form class="flex flex-col gap-5" novalidate onsubmit={send}>
      <Field.Root required invalid={!!errors.email}>
        <Field.Label>Your email</Field.Label>
        <Input type="email" bind:value={email} autocomplete="email" maxlength={254} />
        <Field.Description
          >We send a code here to check it’s yours, and answer here.</Field.Description
        >
        <Field.Error message={errors.email} />
      </Field.Root>
      <Field.Root>
        <Field.Label
          >Your name <span class="font-normal text-muted-foreground">(optional)</span></Field.Label
        >
        <Input bind:value={name} autocomplete="name" maxlength={120} />
      </Field.Root>
      <Field.Root>
        <Field.Label>What would you like?</Field.Label>
        <Select options={kindOptions} value={kind} onValueChange={(v) => (kind = v as DsrKind)} />
      </Field.Root>
      <Field.Root>
        <Field.Label
          >Restaurant <span class="font-normal text-muted-foreground">(if it’s about one)</span
          ></Field.Label
        >
        <Input bind:value={restaurant} maxlength={120} />
        <Field.Description
          >Its name as on your bill, or the link from its QR code.</Field.Description
        >
      </Field.Root>
      <Field.Root required invalid={!!errors.message}>
        <Field.Label>Details</Field.Label>
        <Textarea bind:value={message} rows={5} maxlength={2000} />
        <Field.Description
          >What you’d like, and anything that helps find your details (the phone number you ordered
          with, a date). Only the people answering you see this.</Field.Description
        >
        <Field.Error message={errors.message} />
      </Field.Root>
      <Field.Root orientation="horizontal">
        <Checkbox bind:checked={inEuOrUk} name="inEuOrUk" />
        <Field.Label class="font-normal">I’m in the EU or the UK</Field.Label>
      </Field.Root>
      <!-- Left empty by people; bots fill it. -->
      <div class="sr-only" aria-hidden="true">
        <Input bind:value={website} name="website" tabindex={-1} autocomplete="off" />
      </div>
      <FormAlert message={failure} />
      <Button type="submit" loading={busy} class="self-start">Send request</Button>
    </form>
  {:else if step === 'code'}
    <section class="flex flex-col gap-5" aria-labelledby="code-h">
      <div class="flex flex-col gap-2">
        <h2
          id="code-h"
          tabindex="-1"
          bind:this={codeHeading}
          class="text-lg font-semibold text-foreground outline-none"
        >
          Check your email
        </h2>
        <p class="text-sm leading-6 text-muted-foreground">
          We sent a 6-digit code to <span class="font-medium text-foreground">{email.trim()}</span>.
          It works for 30 minutes. Until you enter it, nobody sees your request.
        </p>
      </div>
      <Field.Root required invalid={!!codeError}>
        <Field.Label>Code</Field.Label>
        <OtpInput bind:value={code} onComplete={() => verify()} />
        <Field.Error message={codeError ?? undefined} />
      </Field.Root>
      <div class="flex flex-wrap gap-2">
        <Button loading={busy} onclick={verify}>Confirm</Button>
        <Button
          variant="ghost"
          onclick={() => {
            step = 'form';
            code = '';
            codeError = null;
          }}>Change the email or start again</Button
        >
      </div>
    </section>
  {:else if result}
    <h2 tabindex="-1" bind:this={doneHeading} class="sr-only">Request sent</h2>
    <Alert tone="success" title="We have your request">
      Your reference is <span class="font-mono">{result.reference}</span>. We emailed you a receipt.
    </Alert>
    <p class="text-sm leading-6 text-muted-foreground">
      {#if result.routedTo === 'restaurant' && result.restaurantName}
        We’ve passed it to {result.restaurantName}, which holds your details. It will answer you by {formatDate(
          result.dueAt,
        )}.
      {:else}
        Our Grievance Officer will answer you by {formatDate(result.dueAt)}.
      {/if}
      If you’re not satisfied with the answer, you can complain to the Data Protection Board of India.
    </p>
  {/if}
</main>
