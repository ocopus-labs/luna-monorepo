<script lang="ts">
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

  const member = $derived(members.data?.find((m) => m.userId === userId) ?? null);
  // Someone else's WhatsApp: they add and confirm their own number, signed
  // in as themselves. Only your own number is entered here.
  const forOther = $derived(channel === 'whatsapp' && !!member && !member.isSelf);
  const firstName = $derived(member?.name.split(/\s+/)[0] ?? 'them');
  const options = $derived(
    (members.data ?? []).map((m) => ({
      value: m.userId,
      label: m.isSelf ? `${m.name} (you)` : m.name,
      hint: roleLabel(m.role),
    })),
  );
  const errors = $derived({
    member: !userId ? 'Choose who gets the summary.' : '',
    phone:
      channel === 'whatsapp' && !forOther && !looksLikePhone(phone)
        ? 'Enter their WhatsApp number with the country code.'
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
        toast.success(`We’ve asked ${firstName} to add their number`, {
          description: 'They confirm it with a code in their own account.',
        });
        open = false;
      } else if (created.status === 'pending') {
        pending = created;
        step = 'code';
        code = '';
      } else {
        toast.success(`${created.name} will get the summary by email`);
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
      codeError = 'Enter the 6 digits from WhatsApp.';
      return;
    }
    busy = true;
    codeError = null;
    try {
      const done = await verifySummaryRecipient(ws.client, ws.businessId, pending.id, value);
      onChanged();
      toast.success(`${done.name} will get the summary on WhatsApp`);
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
      toast.success(`New code sent to ${pending.maskedAddress}`);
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
        <Dialog.Title>Add recipient</Dialog.Title>
        <Dialog.Description>
          Owners, managers and the accountant can get the summary. It has sales figures, so staff
          can’t.
        </Dialog.Description>
      </Dialog.Header>

      {#if members.isError}
        <ErrorState
          level={3}
          title="Couldn’t load your team"
          message={toPresentedError(members.error).message}
          onRetry={() => members.refetch()}
          retrying={members.isFetching}
          class="items-start text-left"
        />
      {:else if !members.data}
        <div class="flex flex-col gap-5" aria-busy="true">
          <span class="sr-only">Loading…</span>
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
            <Field.Label>Member</Field.Label>
            <Combobox
              bind:value={userId}
              {options}
              placeholder="Search by name"
              emptyText="No owner, manager or accountant matches"
            />
            {#if shown.member}
              <Field.Error message={shown.member} />
            {:else}
              <Field.Description>
                Not listed? Invite them on Team as a manager or the accountant first.
              </Field.Description>
            {/if}
          </Field.Root>

          <Field.Root>
            <Field.Label>Send by</Field.Label>
            <SegmentedControl
              options={[
                { value: 'whatsapp', label: 'WhatsApp', icon: 'messages', disabled: !whatsappOk },
                { value: 'email', label: 'Email', icon: 'mail' },
              ]}
              value={channel}
              onValueChange={(v) => (channel = v as 'whatsapp' | 'email')}
            />
            {#if !whatsappOnPlan}
              <Field.Description>WhatsApp summaries are on Starter and up.</Field.Description>
            {:else if !whatsappAvailable}
              <Field.Description>WhatsApp isn’t connected yet. Email works now.</Field.Description>
            {/if}
          </Field.Root>

          {#if forOther}
            <p class="flex items-start gap-2.5 text-sm text-muted-foreground" data-invite-notice>
              <Icon name="info" size={20} class="mt-px shrink-0" />
              <span>
                We’ll ask {member?.name} to add their WhatsApp number in their account, by email and in
                the app. Only they can enter the code, so the summary only reaches a number they confirmed
                themselves.
              </span>
            </p>
          {:else if channel === 'whatsapp'}
            <Field.Root invalid={!!shown.phone} required>
              <Field.Label>WhatsApp number</Field.Label>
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
                <Field.Description
                  >With the country code. We assume +91 without one.</Field.Description
                >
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
                To their account email, {member.maskedEmail}. They can stop it in their account.
              </span>
            </p>
          {/if}

          {#if failure}<Alert tone="destructive">{failure}</Alert>{/if}

          <Dialog.Footer>
            <Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
            <Button type="submit" loading={busy}>
              {forOther
                ? `Ask ${firstName}`
                : channel === 'whatsapp'
                  ? 'Send code'
                  : 'Add recipient'}
            </Button>
          </Dialog.Footer>
        </form>
      {/if}
    {:else if pending}
      <Dialog.Header>
        <Dialog.Title>Enter the code</Dialog.Title>
        <Dialog.Description>
          We sent a 6-digit code on WhatsApp to {pending.maskedAddress}. It works for 10 minutes.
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
          <Field.Label>Code</Field.Label>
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
              From your WhatsApp. Confirming records your opt-in.
            </Field.Description>
          {/if}
        </Field.Root>
        <Dialog.Footer>
          <Button variant="ghost" onclick={resend} loading={resending} disabled={busy}>
            Resend code
          </Button>
          <Button type="submit" loading={busy}>Verify</Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
