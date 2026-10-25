<script lang="ts">
  import {
    createMemberInvite,
    formatDateTime,
    type BrandOutlet,
    type MemberInviteCreated,
  } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, Button, CopyButton, Dialog, Field, Input } from '@ocopus/ui';
  import { browserStaffClient } from '$lib/session/staff';
  import HqPlanNotice from './HqPlanNotice.svelte';
  import RoleOutletFields from './RoleOutletFields.svelte';
  import { hqWriteFailure, type HqWriteFailure } from './admin';

  /**
   * Invite a person to the brand HQ (RX-42, franchise-plan §2.7, §5 Team).
   * The code is shown once; the person signs in with this address and
   * accepts it from their account (`/dashboard/brand-invite`). Nobody joins
   * without accepting, and the reply never says whether the address has an
   * account.
   */
  interface Props {
    open: boolean;
    brandId: string;
    owner: boolean;
    founder: boolean;
    outlets: readonly BrandOutlet[];
    onCreated: () => void | Promise<void>;
  }
  let { open = $bindable(false), brandId, owner, founder, outlets, onCreated }: Props = $props();
  const client = browserStaffClient();
  const acceptPath = '/dashboard/brand-invite';

  let email = $state('');
  let role = $state('area_manager');
  let businessIds = $state<string[]>([]);
  let created = $state<MemberInviteCreated | null>(null);
  let busy = $state(false);
  let failure = $state<HqWriteFailure | null>(null);
  const validEmail = $derived(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()));
  let emailTouched = $state(false);
  const emailInvalid = $derived(emailTouched && email.trim().length > 0 && !validEmail);
  const ready = $derived(validEmail && (role !== 'area_manager' || businessIds.length > 0));

  $effect(() => {
    if (open) {
      email = '';
      emailTouched = false;
      role = 'area_manager';
      businessIds = [];
      created = null;
      failure = null;
    }
  });

  async function submit() {
    busy = true;
    failure = null;
    try {
      created = await createMemberInvite(client, brandId, {
        email: email.trim(),
        role,
        ...(role === 'area_manager' ? { businessIds } : {}),
      });
      await onCreated();
    } catch (e) {
      failure = hqWriteFailure(e);
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg">
    <Dialog.Header>
      <Dialog.Title>{created ? m.hq_team_invite_shown_title() : m.hq_team_invite()}</Dialog.Title>
      <Dialog.Description>
        {created
          ? m.hq_team_invite_shown_body({ email: created.email, path: acceptPath })
          : m.hq_team_invite_lead()}
      </Dialog.Description>
    </Dialog.Header>

    {#if created}
      <div class="flex flex-col gap-3">
        <div class="flex items-center gap-3">
          <span
            class="font-mono text-2xl font-semibold tracking-wider text-foreground"
            data-private
            data-testid="hq-invite-code">{created.code}</span
          >
          <CopyButton value={created.code} aria-label={m.common_copy()} />
        </div>
        <p class="text-sm text-muted-foreground">
          {m.hq_codes_expires({ date: formatDateTime(created.expiresAt) })}
        </p>
      </div>
      <Dialog.Footer>
        <Button onclick={() => (open = false)}>{m.common_done()}</Button>
      </Dialog.Footer>
    {:else}
      <form
        class="flex flex-col gap-5"
        onsubmit={(e) => {
          e.preventDefault();
          if (ready) void submit();
        }}
      >
        <Field.Root invalid={emailInvalid} required>
          <Field.Label>{m.hq_team_email_label()}</Field.Label>
          <Input
            data-private
            bind:value={email}
            type="email"
            autocomplete="off"
            maxlength={254}
            data-testid="hq-invite-email"
            onblur={() => (emailTouched = true)}
          />
          {#if emailInvalid}
            <Field.Error message={m.team_invite_err_email_invalid()} />
          {:else}
            <Field.Description>{m.hq_team_email_hint()}</Field.Description>
          {/if}
        </Field.Root>
        <RoleOutletFields bind:role bind:businessIds {outlets} {founder} />
        {#if failure}
          {#if failure.plan}<HqPlanNotice {owner} />{:else}<Alert tone="destructive"
              >{failure.message}</Alert
            >{/if}
        {/if}
        <Dialog.Footer>
          <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
          <Button type="submit" loading={busy} disabled={!ready}>{m.hq_team_invite_create()}</Button
          >
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
