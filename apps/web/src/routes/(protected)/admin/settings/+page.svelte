<script lang="ts">
  import {
    adminConsoleKeys,
    fetchAdminMaintenance,
    formatDateTime,
    setAdminMaintenance,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    ErrorState,
    Field,
    Input,
    Skeleton,
    StatusBadge,
    Switch,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { invalidate } from '$app/navigation';
  import ConfirmDialog from '$lib/account/ConfirmDialog.svelte';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { withStepUp } from '$lib/admin/step-up.svelte';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa18 Settings: maintenance only (D17, BE-38). On: every API route
   * answers 503 to everyone except super admins on their own session, live
   * connections are refused, and the web shows `/maintenance` with the
   * message and expected end. Webhooks keep flowing. Turning it on asks for
   * a code; the change reaches every server within about 5 seconds.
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
  let until = $state('');
  let startsAt = $state('');
  let seeded = $state(false);
  $effect(() => {
    if (seeded || !setting.data) return;
    on = setting.data.on;
    message = setting.data.message ?? '';
    until = setting.data.until ? toLocalInput(setting.data.until) : '';
    startsAt = setting.data.startsAt ? toLocalInput(setting.data.startsAt) : '';
    seeded = true;
  });

  /** ISO → `YYYY-MM-DDTHH:mm` in IST for the datetime field. */
  function toLocalInput(iso: string): string {
    const d = new Date(new Date(iso).getTime() + 330 * 60_000);
    return d.toISOString().slice(0, 16);
  }
  const fromLocalInput = (v: string) => (v ? new Date(`${v}:00+05:30`).toISOString() : null);

  const dirty = $derived(
    !!setting.data &&
      (on !== setting.data.on ||
        (message.trim() || null) !== (setting.data.message ?? null) ||
        fromLocalInput(until) !==
          (setting.data.until ? new Date(setting.data.until).toISOString() : null) ||
        fromLocalInput(startsAt) !==
          (setting.data.startsAt ? new Date(setting.data.startsAt).toISOString() : null)),
  );
  // A planned start must come before the expected end (the API refuses it too).
  const windowError = $derived(
    startsAt && until && fromLocalInput(until)! <= fromLocalInput(startsAt)!
      ? 'The expected end must be after the planned start.'
      : null,
  );

  let confirmOpen = $state(false);
  async function save() {
    const body = {
      on,
      message: message.trim() || null,
      until: fromLocalInput(until),
      startsAt: fromLocalInput(startsAt),
    };
    const run = () => setAdminMaintenance(client, body);
    const next = await (on ? withStepUp(run) : run());
    await queryClient.setQueryData(adminConsoleKeys.maintenance(), next);
    await queryClient.invalidateQueries({ queryKey: adminConsoleKeys.all });
    await invalidate('admin:shell');
    toast.success(next.on ? 'Maintenance is on' : 'Maintenance is off');
  }
</script>

<svelte:head><title>Maintenance · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col">
  <PageHeader
    title="Maintenance"
    lead="The only platform setting. While it’s on, everyone except super admins sees the maintenance page; payment webhooks keep arriving so billing stays current."
  />

  {#if section.current.status === 'loading'}
    <div class="flex flex-col gap-4" aria-busy="true" aria-label="Loading">
      <Skeleton class="h-16 w-full" /><Skeleton class="h-28 w-full" />
    </div>
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load the maintenance setting"
      message={section.current.error.message}
      onRetry={() => setting.refetch()}
      retrying={setting.isFetching}
    />
  {:else if setting.data}
    <form
      class="flex flex-col"
      onsubmit={(e) => {
        e.preventDefault();
        confirmOpen = true;
      }}
    >
      <div class="flex flex-col divide-y border-y">
        <div class="grid gap-4 py-5 md:grid-cols-[16rem_minmax(0,1fr)]">
          <div class="flex flex-col gap-1">
            <p class="text-sm font-medium">Status</p>
            <p class="text-sm text-muted-foreground">
              Now <StatusBadge
                tone={setting.data.on ? 'warning' : 'success'}
                label={setting.data.on ? 'On' : 'Off'}
              />
            </p>
          </div>
          <Field.Root orientation="horizontal">
            <Switch bind:checked={on} />
            <Field.Label>Maintenance mode</Field.Label>
            <Field.Description
              >Turning it on asks for a code from your authenticator app.</Field.Description
            >
          </Field.Root>
        </div>
        <div class="grid gap-4 py-5 md:grid-cols-[16rem_minmax(0,1fr)]">
          <div>
            <p class="text-sm font-medium">What people see</p>
            <p class="text-sm text-muted-foreground">On the maintenance page and in the app.</p>
          </div>
          <div class="flex max-w-xl flex-col gap-4">
            <Field.Root>
              <Field.Label>Message</Field.Label>
              <Textarea
                bind:value={message}
                rows={3}
                maxlength={200}
                placeholder="We’re upgrading our servers. Orders already placed are safe."
              />
              <Field.Description>{200 - message.length} characters left.</Field.Description>
            </Field.Root>
            <Field.Root class="max-w-64">
              <Field.Label>Planned start (IST)</Field.Label>
              <Input type="datetime-local" bind:value={startsAt} />
              <Field.Description
                >Staff see a notice in the app from 24 hours before. It doesn’t turn maintenance on
                by itself.</Field.Description
              >
            </Field.Root>
            <Field.Root class="max-w-64">
              <Field.Label>Expected back (IST)</Field.Label>
              <Input type="datetime-local" bind:value={until} />
              <Field.Description
                >Shown to people; maintenance stays on until you turn it off.</Field.Description
              >
              <Field.Error message={windowError} />
            </Field.Root>
          </div>
        </div>
      </div>
      <div class="flex justify-end pt-6">
        <Button type="submit" disabled={!dirty || !!windowError}>Save</Button>
      </div>
    </form>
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
        ? `Within about 5 seconds every API answers "maintenance" to everyone except super admins, open live connections are refused on reconnect, and people see the maintenance page${until ? ` until about ${formatDateTime(fromLocalInput(until)!)}` : ''}.`
        : setting.data.on
          ? 'Everyone can use the product again within about 5 seconds.'
          : startsAt
            ? `Maintenance stays off. Staff see a notice in the app from 24 hours before ${formatDateTime(fromLocalInput(startsAt)!)} (IST).`
            : 'Maintenance stays off.'}
      confirmLabel={on ? 'Turn on' : setting.data.on ? 'Turn off' : 'Save'}
      tone={on ? 'destructive' : 'primary'}
      onConfirm={save}
    />
  {/if}
</div>
