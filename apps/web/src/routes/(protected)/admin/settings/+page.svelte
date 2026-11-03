<script lang="ts">
  import {
    adminConsoleKeys,
    fetchAdminMaintenance,
    formatDateTime,
    setAdminMaintenance,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Badge,
    ErrorState,
    FormFooter,
    FormSkeleton,
    Input,
    PageHeader,
    SettingRow,
    SettingsGroup,
    Switch,
    Textarea,
    TimeInput,
    toast,
  } from '@ocopus/ui';
  import { invalidate } from '$app/navigation';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import { withStepUp } from '$lib/admin/step-up.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa18 Settings: maintenance only (D17, BE-38; UI-4g Settings form). On:
   * every API route answers 503 to everyone except super admins on their
   * own session, live connections are refused, and the web shows
   * `/maintenance` with the message and expected end. Webhooks keep flowing.
   * Turning it on asks for a code; the change reaches every server within
   * about 5 seconds. Times are India time, entered as a day and a 24-hour
   * time; the planned start and the message show only while they matter.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const setting = createQuery(() => ({
    queryKey: adminConsoleKeys.maintenance(),
    queryFn: () => fetchAdminMaintenance(client),
    staleTime: 0,
  }));
  const section = sectionState(
    () => setting,
    () => ({ isEmpty: () => false }),
  );

  let on = $state(false);
  let message = $state('');
  let untilDay = $state('');
  let untilTime = $state('');
  let startDay = $state('');
  let startTime = $state('');
  let seeded = $state(false);

  /** ISO → `YYYY-MM-DD` and `HH:mm` in IST. */
  function split(iso: string | null | undefined): [string, string] {
    if (!iso) return ['', ''];
    const d = new Date(new Date(iso).getTime() + 330 * 60_000).toISOString();
    return [d.slice(0, 10), d.slice(11, 16)];
  }
  /** IST day + time → ISO; a day alone means 00:00. */
  const join = (day: string, time: string) =>
    day ? new Date(`${day}T${time || '00:00'}:00+05:30`).toISOString() : null;
  const iso = (v: string | null | undefined) => (v ? new Date(v).toISOString() : null);

  function reset() {
    if (!setting.data) return;
    on = setting.data.on;
    message = setting.data.message ?? '';
    [untilDay, untilTime] = split(setting.data.until);
    [startDay, startTime] = split(setting.data.startsAt);
  }
  $effect(() => {
    if (seeded || !setting.data) return;
    reset();
    seeded = true;
  });

  const until = $derived(join(untilDay, untilTime));
  const startsAt = $derived(join(startDay, startTime));
  const changes = $derived.by(() => {
    const d = setting.data;
    if (!d) return 0;
    return [
      on !== d.on,
      (message.trim() || null) !== (d.message ?? null),
      until !== iso(d.until),
      startsAt !== iso(d.startsAt),
    ].filter(Boolean).length;
  });
  // A planned start must come before the expected end (the API refuses it too).
  const windowError = $derived(
    startsAt && until && until <= startsAt ? 'The expected end must be after the planned start.' : null,
  );

  let confirmOpen = $state(false);
  let saving = $state(false);
  async function save() {
    const body = { on, message: message.trim() || null, until, startsAt };
    const run = () => setAdminMaintenance(client, body);
    saving = true;
    try {
      const next = await (on ? withStepUp(run) : run());
      await queryClient.setQueryData(adminConsoleKeys.maintenance(), next);
      await queryClient.invalidateQueries({ queryKey: adminConsoleKeys.all });
      await invalidate('admin:shell');
      toast.success(next.on ? 'Maintenance is on' : 'Maintenance is off');
    } finally {
      saving = false;
    }
  }

  const summaryLine = $derived.by(() => {
    const d = setting.data;
    if (!d) return null;
    if (d.on)
      return d.until
        ? `Maintenance is on. People are told to expect it back around ${formatDateTime(d.until)}.`
        : 'Maintenance is on. Only super admins can use the product.';
    if (d.startsAt)
      return `Maintenance is off. Staff see a notice about the one planned for ${formatDateTime(d.startsAt)}.`;
    return 'Maintenance is off. Everyone can use the product.';
  });
</script>

<svelte:head><title>Maintenance · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex max-w-[68rem] flex-col gap-10">
  <PageHeader
    title="Maintenance"
    description="While it’s on, everyone except super admins sees the maintenance page; payment webhooks keep arriving so billing stays current."
  >
    {#snippet status()}
      {#if setting.data?.on}<Badge tone="warning">On</Badge>{/if}
    {/snippet}
    {#snippet meta()}{#if summaryLine}{summaryLine}{/if}{/snippet}
  </PageHeader>

  {#if section.current.status === 'loading'}
    <FormSkeleton rows={4} toggles />
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load the maintenance setting"
      message="{section.current.error
        .message} Nothing was changed: the product stays as it was."
      onRetry={() => setting.refetch()}
      retrying={setting.isFetching}
    />
  {:else if setting.data}
    <div class="flex flex-col">
      <SettingsGroup
        title="Maintenance mode"
        description="Turning it on asks for a code from your authenticator app. Every server follows within about 5 seconds."
      >
        <SettingRow
          label="Maintenance mode"
          description={on
            ? 'Everyone except super admins sees the maintenance page.'
            : 'Everyone can use the product.'}
        >
          {#snippet control()}
            <Switch bind:checked={on} aria-label="Maintenance mode" />
          {/snippet}
        </SettingRow>
      </SettingsGroup>

      <SettingsGroup
        title="What people see"
        description="On the maintenance page, and as a notice in the app before a planned start. India time."
        class="pt-8"
      >
        <SettingRow
          label="Message"
          description="{200 - message.length} characters left."
          layout="stacked"
        >
          {#snippet control()}
            <Textarea
              bind:value={message}
              rows={3}
              maxlength={200}
              aria-label="Message"
              placeholder="For example: We’re upgrading our servers. Orders already placed are safe."
            />
          {/snippet}
        </SettingRow>
        {#if !on}
          <SettingRow
            label="Planned start"
            description="Staff see a notice in the app from 24 hours before. It doesn’t turn maintenance on by itself."
          >
            {#snippet control()}
              <div class="flex items-center gap-2">
                <Input type="date" bind:value={startDay} aria-label="Planned start day" class="w-40" />
                <TimeInput bind:value={startTime} aria-label="Planned start time" class="w-28" />
              </div>
            {/snippet}
          </SettingRow>
        {/if}
        <SettingRow
          label="Expected back"
          description="Shown to people; maintenance stays on until you turn it off."
          error={windowError}
        >
          {#snippet control()}
            <div class="flex items-center gap-2">
              <Input type="date" bind:value={untilDay} aria-label="Expected back day" class="w-40" />
              <TimeInput bind:value={untilTime} aria-label="Expected back time" class="w-28" />
            </div>
          {/snippet}
        </SettingRow>
      </SettingsGroup>

      <FormFooter
        changes={windowError ? 0 : changes}
        {saving}
        error={windowError}
        onSave={() => (confirmOpen = true)}
        onDiscard={reset}
      />
    </div>
    <ConfirmDialog
      bind:open={confirmOpen}
      title={on
        ? 'Turn maintenance on?'
        : setting.data.on
          ? 'Turn maintenance off?'
          : startsAt
            ? 'Save the maintenance plan?'
            : 'Save the message?'}
      description={on
        ? `Within about 5 seconds every API answers "maintenance" to everyone except super admins, open live connections are refused on reconnect, and people see the maintenance page${until ? ` until about ${formatDateTime(until)}` : ''}.`
        : setting.data.on
          ? 'Everyone can use the product again within about 5 seconds.'
          : startsAt
            ? `Maintenance stays off. Staff see a notice in the app from 24 hours before ${formatDateTime(startsAt)} (India time).`
            : 'Maintenance stays off.'}
      confirmLabel={on ? 'Turn on' : setting.data.on ? 'Turn off' : 'Save'}
      tone={on ? 'destructive' : 'primary'}
      onConfirm={save}
    />
  {/if}
</div>
