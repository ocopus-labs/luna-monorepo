<script lang="ts">
  import {
    ApiError,
    formatDate,
    submitPrivacyRequest,
    toPresentedError,
    verifyPrivacyRequest,
    type PrivacyRequestVerified,
  } from '@ocopus/client-core';
  import { DSR_PUBLIC_KINDS, type DsrKind } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { kindLabel } from '$lib/privacy/labels';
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

  const kindOptions = $derived(
    DSR_PUBLIC_KINDS.map((k) => ({
      value: k,
      label: {
        access: m.privacy_form_kind_access,
        correction: m.privacy_form_kind_correction,
        erasure: m.privacy_form_kind_erasure,
        grievance: m.privacy_form_kind_grievance,
        nomination: () => kindLabel('nomination'),
      }[k](),
    })),
  );

  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  async function send(event: SubmitEvent) {
    event.preventDefault();
    const e: Record<string, string> = {};
    if (!EMAIL.test(email.trim())) e.email = m.privacy_form_err_email();
    if (message.trim().length < 10) e.message = m.privacy_form_err_message();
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
      failure = p.kind === 'rate-limited' ? m.privacy_form_err_rate_limited() : p.message;
    } finally {
      busy = false;
    }
  }

  async function verify() {
    if (!/^\d{6}$/.test(code)) {
      codeError = m.privacy_form_err_code();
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
        codeError = m.privacy_form_err_code_expired();
      } else {
        codeError = toPresentedError(err).message;
      }
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>{m.privacy_form_head_title({ app: env.PUBLIC_APP_NAME })}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<main class="mx-auto flex min-h-dvh w-full max-w-[36rem] flex-col gap-8 px-5 py-12">
  <header class="flex flex-col gap-2">
    <p class="text-sm text-muted-foreground">
      {m.privacy_form_eyebrow({ app: env.PUBLIC_APP_NAME })}
    </p>
    <h1 class="text-2xl font-semibold tracking-tight text-foreground">{m.privacy_form_title()}</h1>
    <p class="text-sm leading-6 text-pretty text-muted-foreground">
      {m.privacy_form_intro({ app: env.PUBLIC_APP_NAME })}
    </p>
  </header>

  {#if step === 'form'}
    <form class="flex flex-col gap-5" novalidate onsubmit={send}>
      <Field.Root required invalid={!!errors.email}>
        <Field.Label>{m.privacy_form_email()}</Field.Label>
        <Input type="email" bind:value={email} autocomplete="email" maxlength={254} />
        <Field.Description>{m.privacy_form_email_hint()}</Field.Description>
        <Field.Error message={errors.email} />
      </Field.Root>
      <Field.Root>
        <Field.Label
          >{m.privacy_form_name()}
          <span class="font-normal text-muted-foreground">{m.privacy_form_optional()}</span
          ></Field.Label
        >
        <Input bind:value={name} autocomplete="name" maxlength={120} />
      </Field.Root>
      <Field.Root>
        <Field.Label>{m.privacy_form_what()}</Field.Label>
        <Select options={kindOptions} value={kind} onValueChange={(v) => (kind = v as DsrKind)} />
      </Field.Root>
      <Field.Root>
        <Field.Label
          >{m.privacy_form_restaurant()}
          <span class="font-normal text-muted-foreground">{m.privacy_form_restaurant_if()}</span
          ></Field.Label
        >
        <Input bind:value={restaurant} maxlength={120} />
        <Field.Description>{m.privacy_form_restaurant_hint()}</Field.Description>
      </Field.Root>
      <Field.Root required invalid={!!errors.message}>
        <Field.Label>{m.privacy_form_details()}</Field.Label>
        <Textarea bind:value={message} rows={5} maxlength={2000} />
        <Field.Description>{m.privacy_form_details_hint()}</Field.Description>
        <Field.Error message={errors.message} />
      </Field.Root>
      <Field.Root orientation="horizontal">
        <Checkbox bind:checked={inEuOrUk} name="inEuOrUk" />
        <Field.Label class="font-normal">{m.privacy_form_eu_uk()}</Field.Label>
      </Field.Root>
      <!-- Left empty by people; bots fill it. -->
      <div class="sr-only" aria-hidden="true">
        <Input bind:value={website} name="website" tabindex={-1} autocomplete="off" />
      </div>
      <FormAlert message={failure} />
      <Button type="submit" loading={busy} class="self-start">{m.privacy_form_send()}</Button>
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
          {m.privacy_form_check_email()}
        </h2>
        <p class="text-sm leading-6 text-muted-foreground">
          <RichText text={m.privacy_form_code_sent({ email: slot('email') })}
            >{#snippet part()}<span class="font-medium text-foreground">{email.trim()}</span
              >{/snippet}</RichText
          >
        </p>
      </div>
      <Field.Root required invalid={!!codeError}>
        <Field.Label>{m.privacy_form_code()}</Field.Label>
        <OtpInput bind:value={code} onComplete={() => verify()} />
        <Field.Error message={codeError ?? undefined} />
      </Field.Root>
      <div class="flex flex-wrap gap-2">
        <Button loading={busy} onclick={verify}>{m.common_confirm()}</Button>
        <Button
          variant="ghost"
          onclick={() => {
            step = 'form';
            code = '';
            codeError = null;
          }}>{m.privacy_form_change()}</Button
        >
      </div>
    </section>
  {:else if result}
    <h2 tabindex="-1" bind:this={doneHeading} class="sr-only">{m.privacy_form_sent()}</h2>
    <Alert tone="success" title={m.privacy_form_have_it()}>
      <RichText text={m.privacy_form_reference({ reference: slot('reference') })}
        >{#snippet part()}<span class="font-mono">{result!.reference}</span>{/snippet}</RichText
      >
    </Alert>
    <p class="text-sm leading-6 text-muted-foreground">
      {#if result.routedTo === 'restaurant' && result.restaurantName}
        {m.privacy_form_routed_restaurant({
          restaurant: result.restaurantName,
          date: formatDate(result.dueAt),
        })}
      {:else}
        {m.privacy_form_routed_officer({ date: formatDate(result.dueAt) })}
      {/if}
      {m.privacy_form_dpb()}
    </p>
  {/if}
</main>
