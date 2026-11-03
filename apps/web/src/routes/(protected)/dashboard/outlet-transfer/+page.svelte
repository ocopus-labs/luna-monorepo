<script lang="ts">
  import {
    acceptOutletTransfer,
    previewOutletTransfer,
    toPresentedError,
    type HqAccessLevel,
    type TransferConsent,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    Checkbox,
    Field,
    Input,
    PageHeader,
    RadioGroup,
    SettingsGroup,
    toast,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import ConsentSummary from '$lib/settings/brand/ConsentSummary.svelte';
  import { hqAccessOptions } from '$lib/settings/brand/labels';
  import { tenantBase } from '$lib/tenant/paths';

  /**
   * Accept an outlet (RX-35, franchise-plan §2.2 step 6): the person an
   * owner named enters the transfer code, sees which outlet and brand it is
   * and what HQ will see, chooses HQ's access when the outlet becomes theirs
   * as a franchisee, whether the previous owner stays as a manager, and
   * becomes the owner. Only the account the code was issued to can use it.
   */
  const env = publicEnv();
  const client = browserStaffClient();

  let code = $state('');
  let consent = $state<TransferConsent | null>(null);
  let hqAccess = $state<HqAccessLevel>('console');
  let keepPrevious = $state(false);
  let twoFactorCode = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let codeError = $state<string | null>(null);

  async function preview() {
    busy = true;
    error = null;
    try {
      consent = await previewOutletTransfer(client, code);
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }

  async function accept() {
    if (!consent) return;
    busy = true;
    error = null;
    try {
      const outlet = await acceptOutletTransfer(client, {
        code,
        hqAccess,
        keepPreviousOwner: keepPrevious,
        ...(twoFactorCode.trim() ? { twoFactorCode: twoFactorCode.trim() } : {}),
      });
      toast.success(m.account_outlet_transfer_done({ business: consent.business.name }));
      await goto(tenantBase(outlet.type, outlet.slug), { invalidateAll: true });
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head
  ><title>{m.account_outlet_transfer_head({ app: env.PUBLIC_APP_NAME })}</title></svelte:head
>

<PageHeader
  class="pb-8 sm:pb-10"
  title={m.account_outlet_transfer_title()}
  description={m.account_outlet_transfer_lead()}
/>

<SettingsGroup
  class="pb-8"
  id="outlet-transfer"
  title={consent
    ? m.account_outlet_transfer_review({ business: consent.business.name })
    : m.account_outlet_transfer_code_title()}
>
  <div class="flex min-w-0 flex-col gap-5">
    {#if !consent}
      <form
        class="flex flex-col gap-4 sm:flex-row sm:items-end"
        onsubmit={(e) => {
          e.preventDefault();
          // UI-4h: Continue is never greyed out; a short code is said in words.
          if (code.trim().length < 8) {
            codeError = m.account_code_too_short();
            return;
          }
          codeError = null;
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
          <Field.Description>{m.account_outlet_transfer_code_hint()}</Field.Description>
          {#if codeError}<Field.Error>{codeError}</Field.Error>{/if}
        </Field.Root>
        <Button type="submit" disabled={busy} loading={busy}
          >{m.settings_brand_code_continue()}</Button
        >
      </form>
    {:else}
      <div class="flex flex-col gap-6">
        <p class="max-w-prose text-sm leading-6 text-muted-foreground">
          {consent.relationAfter === 'company'
            ? m.account_outlet_transfer_company({
                business: consent.business.name,
                brand: consent.brand.name,
              })
            : m.account_outlet_transfer_franchisee({
                business: consent.business.name,
                brand: consent.brand.name,
              })}
        </p>

        {#if consent.relationAfter === 'franchisee'}
          <ConsentSummary sees={consent.hqSees} neverSees={consent.hqNeverSees} />
          <Field.Root>
            <Field.Label>{m.settings_brand_access_title()}</Field.Label>
            <RadioGroup
              aria-label={m.settings_brand_access_title()}
              options={hqAccessOptions()}
              value={hqAccess}
              onValueChange={(v) => (hqAccess = v === 'manager' ? 'manager' : 'console')}
            />
          </Field.Root>
        {/if}

        <Field.Root orientation="horizontal" class="min-h-11 flex-nowrap items-center gap-3">
          <Checkbox checked={keepPrevious} onCheckedChange={(v) => (keepPrevious = v === true)} />
          <Field.Label class="text-sm font-normal text-foreground"
            >{m.account_outlet_transfer_keep_previous()}</Field.Label
          >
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
          </Field.Root>
        {/if}

        <div class="flex flex-wrap gap-3">
          <Button
            onclick={accept}
            disabled={busy || (consent.twoFactorRequired && !twoFactorCode.trim())}
            loading={busy}
            >{m.account_outlet_transfer_accept({ business: consent.business.name })}</Button
          >
          <Button
            variant="outline"
            disabled={busy}
            onclick={() => {
              consent = null;
              error = null;
            }}>{m.common_cancel()}</Button
          >
        </div>
      </div>
    {/if}
    {#if error}<Alert tone="destructive" class="mt-4">{error}</Alert>{/if}
  </div>
</SettingsGroup>
