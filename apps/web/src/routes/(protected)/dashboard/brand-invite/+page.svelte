<script lang="ts">
  import {
    acceptMemberInvite,
    previewMemberInvite,
    queryKeys,
    toPresentedError,
    type MemberInviteConsent,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, Field, Input, PageHeader, SettingsGroup, toast } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { publicEnv } from '$lib/env';
  import { roleLabel } from '$lib/hq/format';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Accept an HQ invite (RX-42, franchise-plan §2.7): the person a brand
   * owner invited enters the code, sees the brand, the role and (for an area
   * manager) its outlets, and joins the brand's HQ. Only the account the
   * invite was sent to can use it; a wrong code is one calm answer.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  let code = $state('');
  let consent = $state<MemberInviteConsent | null>(null);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let codeError = $state<string | null>(null);

  async function preview() {
    busy = true;
    error = null;
    try {
      consent = await previewMemberInvite(client, code);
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
      const joined = await acceptMemberInvite(client, code);
      toast.success(m.account_brand_invite_done({ brand: consent.brand.name }));
      void queryClient.invalidateQueries({ queryKey: queryKeys.account.brands() });
      await goto(`/franchise/${encodeURIComponent(joined.slug)}`, { invalidateAll: true });
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head><title>{m.account_brand_invite_head({ app: env.PUBLIC_APP_NAME })}</title></svelte:head
>

<PageHeader
  class="pb-8 sm:pb-10"
  title={m.account_brand_invite_title()}
  description={m.account_brand_invite_lead()}
/>

<SettingsGroup
  class="pb-8"
  id="brand-invite"
  title={consent
    ? m.account_brand_invite_review({ brand: consent.brand.name })
    : m.account_brand_invite_code_title()}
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
            data-testid="brand-invite-code"
          />
          <Field.Description>{m.account_brand_invite_code_hint()}</Field.Description>
          {#if codeError}<Field.Error>{codeError}</Field.Error>{/if}
        </Field.Root>
        <Button type="submit" disabled={busy} loading={busy}
          >{m.settings_brand_code_continue()}</Button
        >
      </form>
    {:else}
      <div class="flex flex-col gap-6">
        <p class="max-w-prose text-sm leading-6 text-muted-foreground">
          {consent.role === 'area_manager'
            ? m.account_brand_invite_area({
                brand: consent.brand.name,
                outlets: consent.outlets.join(', '),
              })
            : m.account_brand_invite_role({
                brand: consent.brand.name,
                role: roleLabel(consent.role),
              })}
        </p>
        <div class="flex flex-wrap gap-3">
          <Button onclick={accept} loading={busy} disabled={busy} data-testid="brand-invite-accept"
            >{m.account_brand_invite_accept({ brand: consent.brand.name })}</Button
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
