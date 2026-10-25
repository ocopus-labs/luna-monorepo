<script lang="ts">
  import {
    joinBrand,
    previewBrandJoin,
    toPresentedError,
    type HqAccessLevel,
    type JoinConsent,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Field, Input, RadioGroup, toast } from '@ocopus/ui';
  import ConsentSummary from './ConsentSummary.svelte';
  import { hqAccessOptions } from './labels';

  /**
   * RX-35: the franchisee's side of a join code (franchise-plan §2.2 step 3).
   * The owner types the code the brand gave them, sees exactly what HQ will
   * and won't see, picks HQ's access and joins with this business. A bad
   * code is one answer whatever was wrong with it.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    businessName: string;
    onJoined: () => void | Promise<void>;
  }
  let { client, businessId, businessName, onJoined }: Props = $props();

  let code = $state('');
  let consent = $state<JoinConsent | null>(null);
  let hqAccess = $state<HqAccessLevel>('console');
  let twoFactorCode = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);

  const eligible = $derived(!!consent?.businesses.some((b) => b.id === businessId));

  async function preview() {
    busy = true;
    error = null;
    try {
      consent = await previewBrandJoin(client, code);
      hqAccess = consent.suggestedHqAccess === 'manager' ? 'manager' : 'console';
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }

  async function join() {
    if (!consent) return;
    busy = true;
    error = null;
    try {
      await joinBrand(client, {
        code,
        businessId,
        hqAccess,
        ...(twoFactorCode.trim() ? { twoFactorCode: twoFactorCode.trim() } : {}),
      });
      toast.success(m.settings_brand_joined({ brand: consent.brand.name }));
      consent = null;
      code = '';
      twoFactorCode = '';
      await onJoined();
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }

  function reset() {
    consent = null;
    error = null;
    twoFactorCode = '';
  }
</script>

{#if !consent}
  <form
    class="flex flex-col gap-4 sm:flex-row sm:items-end"
    onsubmit={(e) => {
      e.preventDefault();
      void preview();
    }}
  >
    <Field.Root class="sm:w-60">
      <Field.Label>{m.settings_brand_code_label()}</Field.Label>
      <Input
        data-private
        bind:value={code}
        autocomplete="off"
        autocapitalize="characters"
        spellcheck={false}
        maxlength={12}
        class="font-mono tracking-wider uppercase"
      />
      <Field.Description>{m.settings_brand_code_hint()}</Field.Description>
    </Field.Root>
    <Button type="submit" disabled={busy || code.trim().length < 8} loading={busy}
      >{m.settings_brand_code_continue()}</Button
    >
  </form>
  {#if error}<Alert tone="destructive" class="mt-4">{error}</Alert>{/if}
{:else}
  <div class="flex flex-col gap-6">
    <div class="flex flex-col gap-1">
      <p class="text-base font-semibold text-foreground">
        {m.settings_brand_consent_title({ brand: consent.brand.name })}
      </p>
      <p class="max-w-prose text-sm leading-6 text-muted-foreground">
        {m.settings_brand_consent_lead({ business: businessName })}
      </p>
    </div>

    <ConsentSummary sees={consent.hqSees} neverSees={consent.hqNeverSees} />

    {#if !eligible}
      <Alert tone="warning">{m.settings_brand_not_eligible()}</Alert>
    {:else}
      <Field.Root>
        <Field.Label>{m.settings_brand_access_title()}</Field.Label>
        <RadioGroup
          aria-label={m.settings_brand_access_title()}
          options={hqAccessOptions()}
          value={hqAccess}
          onValueChange={(v) => (hqAccess = v === 'manager' ? 'manager' : 'console')}
        />
        <Field.Description>{m.settings_brand_access_change_later()}</Field.Description>
      </Field.Root>

      {#if consent.twoFactorRequired}
        <Field.Root class="sm:w-60">
          <Field.Label>{m.settings_brand_two_factor_label()}</Field.Label>
          <Input
            data-private
            bind:value={twoFactorCode}
            inputmode="numeric"
            autocomplete="one-time-code"
            maxlength={24}
          />
          <Field.Description>{m.settings_brand_two_factor_hint()}</Field.Description>
        </Field.Root>
      {/if}
    {/if}

    {#if error}<Alert tone="destructive">{error}</Alert>{/if}

    <div class="flex flex-wrap gap-3">
      {#if eligible}
        <Button
          onclick={join}
          disabled={busy || (consent.twoFactorRequired && !twoFactorCode.trim())}
          loading={busy}>{m.settings_brand_join_confirm({ brand: consent.brand.name })}</Button
        >
      {/if}
      <Button variant="outline" onclick={reset} disabled={busy}>{m.common_cancel()}</Button>
    </div>
  </div>
{/if}
