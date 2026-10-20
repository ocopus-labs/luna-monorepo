<script lang="ts">
  import { startImpersonation, type PolicyClient, UserInputError } from '@ocopus/client-core';
  import { Field, RadioGroup, Select, Textarea } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { stopDeviceAlerts } from '$lib/session/staff';
  import { withStepUp } from './step-up.svelte';

  /**
   * pa19, start a support session (D16): a reason (required, it is emailed
   * to the user and goes on the audit), read only by default, "Allow
   * changes" asks for a code, 30 minutes (at most 60). On success the
   * browser reloads into the user's session, so nothing of the admin's
   * session stays in memory.
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    user: { id: string; name: string | null; email: string };
    /** Where to land as the user ("/dashboard", or a business's home). */
    landing?: string;
  }

  let { open = $bindable(false), client, user, landing = '/dashboard' }: Props = $props();

  let reason = $state('');
  let mode = $state<'read' | 'write'>('read');
  let minutes = $state('30');

  const MODES = [
    {
      value: 'read',
      label: 'Read only',
      description: 'See what they see. Every change is refused.',
    },
    {
      value: 'write',
      label: 'Allow changes',
      description:
        'Fix things for them. Billing, payment settings, refunds, team access and sign-in settings stay locked. Asks for a code.',
    },
  ];
  const DURATIONS = [
    { value: '15', label: '15 minutes' },
    { value: '30', label: '30 minutes' },
    { value: '45', label: '45 minutes' },
    { value: '60', label: '60 minutes' },
  ];

  async function start() {
    const text = reason.trim();
    if (text.length < 3) throw new UserInputError('Give a reason of at least 3 characters.');
    // The admin's own alerts stop on this browser first, while their session
    // can still delete the subscription (pwa-brief §6.9); the session that
    // follows is the other account's.
    await stopDeviceAlerts();
    await withStepUp(() =>
      startImpersonation(client, user.id, {
        reason: text,
        mode,
        durationMinutes: Number(minutes),
      }),
    );
    window.location.assign(landing);
  }
</script>

<ConfirmDialog
  bind:open
  title="Start a support session"
  description="You’ll act as {user.name ||
    user.email}. They get an email with your reason, and the session shows on their Security page."
  confirmLabel="Start session"
  busyLabel="Starting…"
  onConfirm={start}
>
  <div class="flex flex-col gap-5">
    <Field.Root required>
      <Field.Label>Reason</Field.Label>
      <Textarea
        bind:value={reason}
        rows={3}
        maxlength={500}
        placeholder="e.g. Owner reports the menu is blank on the POS"
      />
      <Field.Description>Shown to the user in the email. 3 to 500 characters.</Field.Description>
    </Field.Root>
    <Field.Root>
      <Field.Label>Access</Field.Label>
      <RadioGroup
        options={MODES}
        value={mode}
        onValueChange={(v) => (mode = v === 'write' ? 'write' : 'read')}
        aria-label="Access"
      />
    </Field.Root>
    <Field.Root class="max-w-48">
      <Field.Label>Ends after</Field.Label>
      <Select options={DURATIONS} value={minutes} onValueChange={(v) => (minutes = v)} />
    </Field.Root>
  </div>
</ConfirmDialog>
