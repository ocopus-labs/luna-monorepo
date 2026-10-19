<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    addSummaryRecipient,
    dailySummaryKeys,
    fetchSummaryRecipientMembers,
    resendSummaryRecipientCode,
    toPresentedError,
    verifySummaryRecipient,
    type SummaryRecipient,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { untrack } from 'svelte';
  import { DAILY_SUMMARY_NOTICE_TEXT, DAILY_SUMMARY_NOTICE_VERSION } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Combobox,
    Dialog,
    ErrorState,
    Field,
    Icon,
    Input,
    OtpInput,
    SegmentedControl,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import type { SettingsWorkspace } from '$lib/settings/context.svelte';
  import { errorCode, looksLikePhone, roleLabel, withDefaultCountryCode } from './present';

  /**
   * "Add recipient" (§1.8): pick a member (MANAGER and above, or the
   * accountant: the server's list), choose WhatsApp or email, then for
   * WhatsApp read the notice, send a 6-digit code and verify it. Verifying
   * records the opt-in. Email recipients use the member's own account email
   * and are active at once. A drawer on phones and tablets.
   */
  interface Props {
    open: boolean;
    ws: SettingsWorkspace;
    whatsappOnPlan: boolean;
    whatsappAvailable: boolean;
    /** Opens straight at the code step for a recipient still waiting. */
    resume?: SummaryRecipient | null;
    onChanged: () => void;
  }

  let {
    open = $bindable(false),
    ws,
    whatsappOnPlan,
    whatsappAvailable,
    resume = null,
    onChanged,
  }: Props = $props();

  const whatsappOk = $derived(whatsappOnPlan && whatsappAvailable);

  const members = createQuery(() => ({
    queryKey: dailySummaryKeys.members(ws.businessId),
    queryFn: () => fetchSummaryRecipientMembers(ws.client, ws.businessId),
    enabled: open && !resume,
    staleTime: 0,
  }));

  let step = $state<'details' | 'code'>('details');
  let userId = $state('');
  let channel = $state<'whatsapp' | 'email'>('whatsapp');
  let phone = $state('+91 ');
  let code = $state('');
  let pending = $state<SummaryRecipient | null>(null);
  let busy = $state(false);
  let resending = $state(false);
  let tried = $state(false);
  let failure = $state<string | null>(null);
  let codeError = $state<string | null>(null);

  const member = $derived(members.data?.find((x) => x.userId === userId) ?? null);
  // Someone else's WhatsApp: they add and confirm their own number, signed
  // in as themselves. Only your own number is entered here.
  const forOther = $derived(channel === 'whatsapp' && !!member && !member.isSelf);
  const firstName = $derived(member?.name.split(/\s+/)[0] ?? m.settings_notif_them());
  const options = $derived(
    (members.data ?? []).map((x) => ({
      value: x.userId,
      label: x.isSelf ? m.settings_notif_you({ name: x.name }) : x.name,
      hint: roleLabel(x.role),
    })),
  );
  const errors = $derived({
    member: !userId ? m.settings_notif_err_member() : '',
    phone:
      channel === 'whatsapp' && !forOther && !looksLikePhone(phone)
        ? m.settings_notif_err_phone()
        : '',
  });
  const shown = $derived(tried ? errors : { member: '', phone: '' });

  function reset() {
    step = resume ? 'code' : 'details';
    pending = resume;
    userId = '';
    channel = whatsappOk ? 'whatsapp' : 'email';
    phone = '+91 ';
    code = '';
    busy = false;
    resending = false;
    tried = false;
    failure = null;
    codeError = null;
  }

  // Every opening starts fresh (or at the code step for `resume`).
  $effect(() => {
    if (open) untrack(reset);
  });

  async function submitDetails(event: SubmitEvent) {
    event.preventDefault();
    tried = true;
    failure = null;
    if (errors.member || errors.phone) return;
    busy = true;
    try {
      const created = await addSummaryRecipient(ws.client, ws.businessId, {
        userId,
        channel,
        ...(channel === 'whatsapp' &&
          !forOther && {
            address: withDefaultCountryCode(phone),
            noticeVersion: DAILY_SUMMARY_NOTICE_VERSION,
          }),
      });
      onChanged();
      if (created.status === 'invited') {
        toast.success(m.settings_notif_asked({ name: firstName }), {
          description: m.settings_notif_asked_desc(),
        });
        open = false;
      } else if (created.status === 'pending') {
        pending = created;
        step = 'code';
        code = '';
      } else {
        toast.success(m.settings_notif_will_get_email({ name: created.name }));
        open = false;
      }
    } catch (error) {
      failure = toPresentedError(error).message;
    } finally {
      busy = false;
    }
  }

  async function verify(value = code) {
    if (!pending || busy) return;
    if (!/^\d{6}$/.test(value)) {
      codeError = m.settings_notif_err_code();
      return;
    }
    busy = true;
    codeError = null;
    try {
      const done = await verifySummaryRecipient(ws.client, ws.businessId, pending.id, value);
      onChanged();
      toast.success(m.settings_notif_will_get_whatsapp({ name: done.name }));
      open = false;
    } catch (error) {
      const c = errorCode(error);
      codeError = toPresentedError(error).message;
      if (c === 'RECIPIENT_CODE_INVALID' || c === 'RECIPIENT_CODE_EXPIRED') code = '';
    } finally {
      busy = false;
    }
  }

  async function resend() {
    if (!pending) return;
    resending = true;
    codeError = null;
    try {
      pending = await resendSummaryRecipientCode(ws.client, ws.businessId, pending.id);
      code = '';
      toast.success(m.settings_notif_code_sent({ address: pending.maskedAddress }));
    } catch (error) {
      codeError = toPresentedError(error).message;
    } finally {
      resending = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg" data-testid="add-recipient">
    {#if step === 'details'}
      <Dialog.Header>
        <Dialog.Title>{m.settings_notif_add()}</Dialog.Title>
        <Dialog.Description>
          {m.settings_notif_add_desc()}
        </Dialog.Description>
      </Dialog.Header>

      {#if members.isError}
        <ErrorState
          level={3}
          title={m.settings_notif_team_error()}
          message={toPresentedError(members.error).message}
          onRetry={() => members.refetch()}
          retrying={members.isFetching}
          class="items-start text-left"
        />
      {:else if !members.data}
        <div class="flex flex-col gap-5" aria-busy="true">
          <span class="sr-only">{m.settings_loading()}</span>
          <div class="flex flex-col gap-2">
            <Skeleton class="h-4 w-20" /><Skeleton class="h-11 w-full" />
          </div>
          <div class="flex flex-col gap-2">
            <Skeleton class="h-4 w-24" /><Skeleton class="h-10 w-56" />
          </div>
          <div class="flex flex-col gap-2">
            <Skeleton class="h-4 w-32" /><Skeleton class="h-11 w-full" />
          </div>
        </div>
      {:else}
        <form class="flex flex-col gap-6" novalidate onsubmit={submitDetails}>
          <Field.Root invalid={!!shown.member} required>
            <Field.Label>{m.settings_notif_member()}</Field.Label>
            <Combobox
              bind:value={userId}
              {options}
              placeholder={m.settings_notif_search()}
              emptyText={m.settings_notif_no_match()}
            />
            {#if shown.member}
              <Field.Error message={shown.member} />
            {:else}
              <Field.Description>
                {m.settings_notif_not_listed()}
              </Field.Description>
            {/if}
          </Field.Root>

          <Field.Root>
            <Field.Label>{m.settings_notif_send_by()}</Field.Label>
            <SegmentedControl
              options={[
                { value: 'whatsapp', label: 'WhatsApp', icon: 'messages', disabled: !whatsappOk },
                { value: 'email', label: m.settings_general_email(), icon: 'mail' },
              ]}
              value={channel}
              onValueChange={(v) => (channel = v as 'whatsapp' | 'email')}
            />
            {#if !whatsappOnPlan}
              <Field.Description>{m.settings_notif_whatsapp_plan()}</Field.Description>
            {:else if !whatsappAvailable}
              <Field.Description>{m.settings_notif_whatsapp_unavailable()}</Field.Description>
            {/if}
          </Field.Root>

          {#if forOther}
            <p class="flex items-start gap-2.5 text-sm text-muted-foreground" data-invite-notice>
              <Icon name="info" size={20} class="mt-px shrink-0" />
              <span>
                {m.settings_notif_invite_notice({ name: member?.name ?? '' })}
              </span>
            </p>
          {:else if channel === 'whatsapp'}
            <Field.Root invalid={!!shown.phone} required>
              <Field.Label>{m.settings_notif_whatsapp_number()}</Field.Label>
              <Input
                bind:value={phone}
                type="tel"
                inputmode="tel"
                autocomplete="tel"
                class="tabular-nums"
                maxlength={20}
              />
              {#if shown.phone}
                <Field.Error message={shown.phone} />
              {:else}
                <Field.Description>{m.settings_notif_country_code()}</Field.Description>
              {/if}
            </Field.Root>
            <p class="flex items-start gap-2.5 text-sm text-muted-foreground" data-notice>
              <Icon name="info" size={20} class="mt-px shrink-0" />
              <span>{DAILY_SUMMARY_NOTICE_TEXT}</span>
            </p>
          {:else if member}
            <p class="flex items-start gap-2.5 text-sm text-muted-foreground">
              <Icon name="mail" size={20} class="mt-px shrink-0" />
              <span>
                {m.settings_notif_to_email({ email: member.maskedEmail })}
              </span>
            </p>
          {/if}

          {#if failure}<Alert tone="destructive">{failure}</Alert>{/if}

          <Dialog.Footer>
            <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
            <Button type="submit" loading={busy}>
              {forOther
                ? m.settings_notif_ask({ name: firstName })
                : channel === 'whatsapp'
                  ? m.settings_notif_send_code()
                  : m.settings_notif_add()}
            </Button>
          </Dialog.Footer>
        </form>
      {/if}
    {:else if pending}
      <Dialog.Header>
        <Dialog.Title>{m.settings_notif_enter_code_title()}</Dialog.Title>
        <Dialog.Description>
          {m.settings_notif_code_desc({ address: pending.maskedAddress })}
        </Dialog.Description>
      </Dialog.Header>
      <form
        class="flex flex-col gap-6"
        novalidate
        onsubmit={(e) => {
          e.preventDefault();
          void verify();
        }}
      >
        <Field.Root invalid={!!codeError}>
          <Field.Label>{m.settings_notif_code()}</Field.Label>
          <OtpInput
            bind:value={code}
            autofocus
            onComplete={(v) => void verify(v)}
            disabled={busy}
          />
          {#if codeError}
            <Field.Error message={codeError} />
          {:else}
            <Field.Description>
              {m.settings_notif_code_hint()}
            </Field.Description>
          {/if}
        </Field.Root>
        <Dialog.Footer>
          <Button variant="ghost" onclick={resend} loading={resending} disabled={busy}>
            {m.settings_notif_resend()}
          </Button>
          <Button type="submit" loading={busy}>{m.settings_notif_verify()}</Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
