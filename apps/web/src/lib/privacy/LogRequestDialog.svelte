<script lang="ts">
  import {
    logPrivacyRequest,
    privacyRequestKeys,
    type PolicyClient,
    UserInputError,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import {
    DSR_CHANNELS,
    DSR_CHANNEL_LABELS,
    DSR_KINDS,
    DSR_KIND_LABELS,
    DSR_REGIMES,
    DSR_REGIME_LABELS,
    DSR_SUBJECT_KINDS,
    DSR_SUBJECT_KIND_LABELS,
    type DsrChannel,
    type DsrKind,
    type DsrRegime,
    type DsrSubjectKind,
  } from '@ocopus/domain/browser';
  import { Field, Input, Select } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { fromLocalInput, toLocalInput } from '$lib/admin/incidents/incident-view';

  /**
   * Log a request that came in by email, phone, post or in person
   * (compliance PR-4). The deadline runs from when it arrived. Ids only: the
   * ledger holds no names or addresses; keep the correspondence in the
   * mailbox it came to.
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    onCreated: (id: string) => void;
  }

  let { open = $bindable(false), client, onCreated }: Props = $props();
  const queryClient = useQueryClient();

  const CHANNELS = DSR_CHANNELS.filter((c) => c !== 'self_service' && c !== 'web_form');

  let subjectKind = $state<DsrSubjectKind>('staff');
  let subjectId = $state('');
  let businessId = $state('');
  let kind = $state<DsrKind>('access');
  let channel = $state<DsrChannel>('email');
  let regime = $state<DsrRegime>('dpdp');
  let receivedAt = $state(toLocalInput(new Date()));

  $effect(() => {
    if (open) {
      subjectKind = 'staff';
      subjectId = '';
      businessId = '';
      kind = 'access';
      channel = 'email';
      regime = 'dpdp';
      receivedAt = toLocalInput(new Date());
    }
  });

  const ID = /^[A-Za-z0-9_-]{1,64}$/;

  async function create() {
    const received = fromLocalInput(receivedAt);
    if (!received) throw new UserInputError('Enter when the request arrived.');
    const subject = subjectId.trim();
    const business = businessId.trim();
    if (subject && !ID.test(subject))
      throw new UserInputError('The person’s id is letters, digits and dashes.');
    if (business && !ID.test(business))
      throw new UserInputError('The business id is letters, digits and dashes.');
    const r = await logPrivacyRequest(client, {
      subjectKind,
      ...(subject ? { subjectId: subject } : {}),
      ...(business ? { businessId: business } : {}),
      kind,
      channel,
      regime,
      receivedAt: received,
    });
    await queryClient.invalidateQueries({ queryKey: privacyRequestKeys.all });
    onCreated(r.id);
  }
</script>

<!-- Platform admin only (/admin/privacy-requests): English by decision D3. -->
<!-- i18n-ignore-start -->
<ConfirmDialog
  bind:open
  title="Log a privacy request"
  description="For requests that arrived outside the app. The deadline runs from when it arrived."
  confirmLabel="Log request"
  busyLabel="Logging…"
  onConfirm={create}
>
  <div class="flex flex-col gap-5">
    <div class="grid gap-5 sm:grid-cols-2">
      <Field.Root>
        <Field.Label>Asks for</Field.Label>
        <Select
          options={DSR_KINDS.map((k) => ({ value: k, label: DSR_KIND_LABELS[k] }))}
          value={kind}
          onValueChange={(v) => (kind = v as DsrKind)}
        />
      </Field.Root>
      <Field.Root>
        <Field.Label>Came in by</Field.Label>
        <Select
          options={CHANNELS.map((c) => ({ value: c, label: DSR_CHANNEL_LABELS[c] }))}
          value={channel}
          onValueChange={(v) => (channel = v as DsrChannel)}
        />
      </Field.Root>
    </div>
    <div class="grid gap-5 sm:grid-cols-2">
      <Field.Root>
        <Field.Label>Who</Field.Label>
        <Select
          options={DSR_SUBJECT_KINDS.map((k) => ({ value: k, label: DSR_SUBJECT_KIND_LABELS[k] }))}
          value={subjectKind}
          onValueChange={(v) => (subjectKind = v as DsrSubjectKind)}
        />
      </Field.Root>
      <Field.Root>
        <Field.Label
          >Their id <span class="font-normal text-muted-foreground">(optional)</span></Field.Label
        >
        <Input bind:value={subjectId} maxlength={64} autocomplete="off" />
        <Field.Description>A user, customer-account or guest id. Never a name.</Field.Description>
      </Field.Root>
    </div>
    <Field.Root>
      <Field.Label
        >Business id <span class="font-normal text-muted-foreground">(guests only)</span
        ></Field.Label
      >
      <Input bind:value={businessId} maxlength={64} autocomplete="off" />
      <Field.Description
        >The restaurant that holds the guest’s data and answers for it.</Field.Description
      >
    </Field.Root>
    <div class="grid gap-5 sm:grid-cols-2">
      <Field.Root>
        <Field.Label>Law</Field.Label>
        <Select
          options={DSR_REGIMES.map((r) => ({ value: r, label: DSR_REGIME_LABELS[r] }))}
          value={regime}
          onValueChange={(v) => (regime = v as DsrRegime)}
        />
      </Field.Root>
      <Field.Root required>
        <Field.Label>Received</Field.Label>
        <Input type="datetime-local" bind:value={receivedAt} />
      </Field.Root>
    </div>
  </div>
</ConfirmDialog>
<!-- i18n-ignore-end -->
