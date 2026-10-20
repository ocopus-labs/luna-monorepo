<script lang="ts">
  import { createSecurityIncident, type PolicyClient, UserInputError } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import {
    INCIDENT_CATEGORIES,
    INCIDENT_CATEGORY_KEYS,
    INCIDENT_LUNA_ROLES,
    INCIDENT_LUNA_ROLE_LABELS,
    INCIDENT_SEVERITIES,
    INCIDENT_SEVERITY_LABELS,
    type IncidentLunaRole,
    type IncidentSeverity,
  } from '@ocopus/domain/browser';
  import { Field, Input, Select, Switch } from '@ocopus/ui';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { fromLocalInput, toLocalInput } from './incident-view';

  /**
   * Log an incident (runbook §1: log first, investigate after). Only what
   * starts the clocks is asked here; scope, notices and the rest are filled
   * in on the incident page as they become known. No names or contact
   * details in the title: it goes on the audit trail and into notices.
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    onCreated: (id: string) => void;
  }

  let { open = $bindable(false), client, onCreated }: Props = $props();
  const queryClient = useQueryClient();

  let title = $state('');
  let severity = $state<IncidentSeverity>('sev2');
  let category = $state<string>('data_breach');
  let lunaRole = $state<IncidentLunaRole>('both');
  let detectedAt = $state(toLocalInput(new Date()));
  let awareAt = $state(toLocalInput(new Date()));
  let drill = $state(false);

  $effect(() => {
    if (open) {
      title = '';
      severity = 'sev2';
      category = 'data_breach';
      lunaRole = 'both';
      detectedAt = toLocalInput(new Date());
      awareAt = toLocalInput(new Date());
      drill = false;
    }
  });

  const severityOptions = INCIDENT_SEVERITIES.map((s) => ({
    value: s,
    label: INCIDENT_SEVERITY_LABELS[s],
  }));
  const categoryOptions = INCIDENT_CATEGORY_KEYS.map((k) => ({
    value: k,
    label: INCIDENT_CATEGORIES[k],
  }));
  const roleOptions = INCIDENT_LUNA_ROLES.map((r) => ({
    value: r,
    label: INCIDENT_LUNA_ROLE_LABELS[r],
  }));

  async function create() {
    const name = title.trim();
    if (name.length < 3)
      throw new UserInputError('Give the incident a short title (3 characters or more).');
    const detected = fromLocalInput(detectedAt);
    const aware = fromLocalInput(awareAt);
    if (!detected || !aware) throw new UserInputError('Enter when it was detected and confirmed.');
    const incident = await createSecurityIncident(client, {
      title: name,
      severity,
      category,
      lunaRole,
      personalData: lunaRole !== 'none',
      detectedAt: detected,
      awareAt: aware,
      drill,
    });
    await queryClient.invalidateQueries({ queryKey: ['admin', 'incidents'] });
    onCreated(incident.id);
  }
</script>

<ConfirmDialog
  bind:open
  title="Log an incident"
  description="Clocks start from these times. You can correct them later; every change is audited."
  confirmLabel="Log incident"
  busyLabel="Logging…"
  onConfirm={create}
>
  <div class="flex flex-col gap-5">
    <Field.Root required>
      <Field.Label>Title</Field.Label>
      <Input bind:value={title} maxlength={140} placeholder="e.g. Database backup exposed" />
      <Field.Description>What happened, without names or contact details.</Field.Description>
    </Field.Root>
    <div class="grid gap-5 sm:grid-cols-2">
      <Field.Root>
        <Field.Label>Severity</Field.Label>
        <Select
          options={severityOptions}
          value={severity}
          onValueChange={(v) => (severity = v as IncidentSeverity)}
        />
      </Field.Root>
      <Field.Root>
        <Field.Label>Type (CERT-In)</Field.Label>
        <Select options={categoryOptions} value={category} onValueChange={(v) => (category = v)} />
      </Field.Root>
    </div>
    <Field.Root>
      <Field.Label>Whose data</Field.Label>
      <Select
        options={roleOptions}
        value={lunaRole}
        onValueChange={(v) => (lunaRole = v as IncidentLunaRole)}
      />
      <Field.Description
        >Decides which clocks run: restaurants’ guests make us their processor; staff, owners and
        billing make us the fiduciary.</Field.Description
      >
    </Field.Root>
    <div class="grid gap-5 sm:grid-cols-2">
      <Field.Root required>
        <Field.Label>Detected</Field.Label>
        <Input type="datetime-local" bind:value={detectedAt} />
        <Field.Description>First alert or report. CERT-In’s 6 h start here.</Field.Description>
      </Field.Root>
      <Field.Root required>
        <Field.Label>Confirmed</Field.Label>
        <Input type="datetime-local" bind:value={awareAt} />
        <Field.Description>Known to be an incident. The Board’s 72 h start here.</Field.Description>
      </Field.Root>
    </div>
    <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-6">
      <div class="flex min-w-0 flex-1 flex-col gap-0.5">
        <Field.Label>Tabletop drill</Field.Label>
        <Field.Description>Same clocks and screens; no email ever leaves.</Field.Description>
      </div>
      <Switch bind:checked={drill} class="mt-0.5" />
    </Field.Root>
  </div>
</ConfirmDialog>
