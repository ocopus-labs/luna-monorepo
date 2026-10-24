<script lang="ts">
  import {
    clockDistance,
    fetchSecurityIncident,
    formatDateTime,
    incidentKeys,
    toPresentedError,
    updateSecurityIncident,
    type SecurityIncidentDetail,
    type UpdateSecurityIncidentBody,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useNow, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    INCIDENT_CATEGORIES,
    INCIDENT_DATA_CATEGORIES,
    INCIDENT_DATA_CATEGORY_KEYS,
    INCIDENT_LUNA_ROLE_LABELS,
    INCIDENT_SEVERITY_LABELS,
    INCIDENT_STATUSES,
    INCIDENT_STATUS_LABELS,
    type IncidentCategory,
    type IncidentLunaRole,
    type IncidentSeverity,
    type IncidentStatus,
  } from '@ocopus/domain/browser';
  import {
    Badge,
    Button,
    Checkbox,
    ErrorState,
    Field,
    Icon,
    Input,
    Select,
    Skeleton,
    StatusBadge,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import TenantNoticeDialog from '$lib/admin/incidents/TenantNoticeDialog.svelte';
  import {
    CLOCK_STATE_LABELS,
    clockTone,
    fromLocalInput,
    noticeStatusLabel,
    severityTone,
    statusTone,
    toLocalInput,
  } from '$lib/admin/incidents/incident-view';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * One incident (compliance PR-6, runbook §3–§7): the legal clocks with
   * countdowns, the timeline that stops them, scope (businesses, counts,
   * data categories; never names), the owners' notice tool with its send
   * log, and status with closure notes. Every save is audited.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const now = useNow(30_000);
  const id = $derived(page.params.id ?? '');

  const detail = createQuery(() => ({
    queryKey: incidentKeys.detail(id),
    queryFn: () => fetchSecurityIncident(client, id),
    enabled: !!id,
    staleTime: 10_000,
  }));
  const section = sectionState(
    () => detail,
    () => ({ isEmpty: () => false }),
  );

  // ── Editable drafts, reset whenever the saved incident changes ──────
  const TIMELINE = [
    ['occurredAt', 'Began', 'When the incident started, if known.'],
    ['detectedAt', 'Detected', 'First alert or report.'],
    ['awareAt', 'Confirmed', 'Known to be an incident.'],
    ['containedAt', 'Contained', 'The leak or access stopped.'],
    ['certInReportedAt', 'Reported to CERT-In', 'incident@cert-in.org.in (runbook §6.1).'],
    ['boardIntimatedAt', 'Board intimated', 'DPDP Rule 7(2)(a).'],
    ['boardReportAt', 'Board report sent', 'DPDP Rule 7(2)(b), the 72-hour report.'],
    ['tenantsNotifiedAt', 'Owners notified', 'Set by the notice tool, or by hand.'],
    ['usersNotifiedAt', 'Users notified', 'DPDP Rule 7(1), our own users.'],
  ] as const;
  type TimelineKey = (typeof TIMELINE)[number][0];

  let times = $state<Record<TimelineKey, string>>({} as Record<TimelineKey, string>);
  let certInReference = $state('');
  let summary = $state('');
  let businessIds = $state('');
  let userCount = $state('');
  let guestCount = $state('');
  let categories = $state<string[]>([]);
  let status = $state<IncidentStatus>('open');
  let closureNotes = $state('');
  type Part = 'timeline' | 'scope' | 'status';
  function sync(i: SecurityIncidentDetail, parts: readonly Part[]) {
    if (parts.includes('timeline')) {
      times = Object.fromEntries(
        TIMELINE.map(([k]) => [k, toLocalInput(i[k] as unknown as string | null)]),
      ) as Record<TimelineKey, string>;
      certInReference = i.certInReference ?? '';
    }
    if (parts.includes('scope')) {
      summary = i.summary ?? '';
      businessIds = i.affectedBusinesses.map((b) => b.id).join('\n');
      userCount = i.affectedUserCount == null ? '' : String(i.affectedUserCount);
      guestCount = i.affectedGuestCount == null ? '' : String(i.affectedGuestCount);
      categories = [...i.dataCategories];
    }
    if (parts.includes('status')) {
      status = i.status as IncidentStatus;
      closureNotes = i.closureNotes ?? '';
    }
  }

  // Fill the drafts once per incident. After that a save refreshes only its
  // own section (and the notice tool only the timeline), so unsaved edits in
  // the other sections survive.
  let loadedId = $state<string | null>(null);
  $effect(() => {
    const i = detail.data;
    if (!i || i.id === loadedId) return;
    loadedId = i.id;
    sync(i, ['timeline', 'scope', 'status']);
  });

  let saving = $state<Part | null>(null);
  async function save(part: Part, body: UpdateSecurityIncidentBody) {
    saving = part;
    try {
      const next = await updateSecurityIncident(client, id, body);
      applied(next, [part]);
      toast.success('Saved');
    } catch (failure) {
      toast.error('Couldn’t save', { description: toPresentedError(failure).message });
    } finally {
      saving = null;
    }
  }
  function applied(next: SecurityIncidentDetail, parts: readonly Part[]) {
    sync(next, parts);
    queryClient.setQueryData(incidentKeys.detail(id), next);
    void queryClient.invalidateQueries({ queryKey: ['admin', 'incidents', 'list'] });
  }

  function saveTimeline() {
    const body: Record<string, string | null> = {};
    for (const [k] of TIMELINE) body[k] = fromLocalInput(times[k]);
    if (!body.detectedAt || !body.awareAt) {
      toast.error('Detected and Confirmed can’t be empty');
      return;
    }
    void save('timeline', {
      ...(body as UpdateSecurityIncidentBody),
      certInReference: certInReference.trim() || null,
    });
  }
  function stampNow(k: TimelineKey) {
    times[k] = toLocalInput(new Date());
  }

  function saveScope() {
    const ids = businessIds
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const count = (v: string) => (v.trim() === '' ? null : Math.max(0, Math.floor(Number(v))));
    void save('scope', {
      summary: summary.trim() || null,
      affectedBusinessIds: ids,
      affectedUserCount: count(userCount),
      affectedGuestCount: count(guestCount),
      dataCategories: categories,
    });
  }
  function toggleCategory(key: string, on: boolean) {
    categories = on ? [...new Set([...categories, key])] : categories.filter((c) => c !== key);
  }

  function saveStatus() {
    void save('status', { status, closureNotes: closureNotes.trim() || null });
  }

  const statusOptions = INCIDENT_STATUSES.map((s) => ({
    value: s,
    label: INCIDENT_STATUS_LABELS[s],
  }));
  let notifying = $state(false);
</script>

<svelte:head
  ><title>{detail.data?.reference ?? 'Incident'} · Admin · {env.PUBLIC_APP_NAME}</title
  ></svelte:head
>

<div class="flex flex-col gap-10">
  <a
    href="/admin/incidents"
    class="inline-flex min-h-11 w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
    ><Icon name="arrow-left" size={16} /> Incidents</a
  >

  {#if section.current.status === 'loading'}
    <div class="flex flex-col gap-10" aria-busy="true" aria-label="Loading the incident">
      <div class="flex flex-col gap-3">
        <Skeleton class="h-9 w-80 max-w-full" />
        <div class="flex gap-2"><Skeleton class="h-6 w-36" /><Skeleton class="h-6 w-24" /></div>
      </div>
      <div class="flex flex-col gap-3">
        <Skeleton class="h-5 w-28" />
        <ul class="flex flex-col divide-y border-y">
          {#each [0, 1, 2, 3, 4] as row (row)}
            <li class="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_9rem_12rem] sm:items-center">
              <span class="flex flex-col gap-1.5"
                ><Skeleton class="h-4 w-48" /><Skeleton class="h-3 w-72 max-w-full" /></span
              >
              <Skeleton class="h-6 w-20" />
              <Skeleton class="h-4 w-32" />
            </li>
          {/each}
        </ul>
      </div>
      <div class="flex flex-col gap-3">
        <Skeleton class="h-5 w-24" />
        <ul class="flex flex-col divide-y border-y">
          {#each [0, 1, 2, 3] as row (row)}
            <li class="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_16rem_auto] sm:items-center">
              <Skeleton class="h-4 w-40" /><Skeleton class="h-11 w-full" /><Skeleton
                class="h-9 w-14"
              />
            </li>
          {/each}
        </ul>
      </div>
    </div>
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load this incident"
      message={section.current.error.message}
      onRetry={() => detail.refetch()}
      retrying={detail.isFetching}
    />
  {:else if detail.data}
    {@const i = detail.data}
    <div class="flex flex-col gap-3">
      <PageHeader title={i.title} class="pb-0 sm:pb-0" />
      <div class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span class="font-mono text-foreground">{i.reference}</span>
        <StatusBadge
          tone={severityTone(i.severity)}
          label={INCIDENT_SEVERITY_LABELS[i.severity as IncidentSeverity] ?? i.severity}
        />
        <StatusBadge
          tone={statusTone(i.status)}
          label={INCIDENT_STATUS_LABELS[i.status as IncidentStatus] ?? i.status}
        />
        {#if i.drill}<Badge tone="info">Drill</Badge>{/if}
        <span>{INCIDENT_CATEGORIES[i.category as IncidentCategory] ?? i.category}</span>
        <span>· {INCIDENT_LUNA_ROLE_LABELS[i.lunaRole as IncidentLunaRole] ?? i.lunaRole}</span>
      </div>
    </div>

    <!-- Clocks -->
    <section aria-labelledby="incident-clocks" class="flex flex-col gap-3">
      <h2 id="incident-clocks" class="text-base font-semibold">Deadlines</h2>
      <ul class="flex flex-col divide-y border-y">
        {#each i.clocks as c (c.key)}
          {@const distance =
            c.dueAt && c.state !== 'done' ? clockDistance(c.dueAt, now.current) : null}
          <li class="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_9rem_12rem] sm:items-center">
            <div class="flex min-w-0 flex-col">
              <span class="text-sm font-medium"
                >{c.label}{#if c.statutory}<span class="text-muted-foreground">
                    · statutory</span
                  >{/if}</span
              >
              <span class="text-xs text-muted-foreground">{c.note ?? c.basis}</span>
            </div>
            <StatusBadge
              tone={clockTone(c.state)}
              label={CLOCK_STATE_LABELS[c.state] ?? c.state}
              class="w-fit"
            />
            <span class="text-sm tabular-nums">
              {#if c.state === 'done' && c.doneAt}
                <span class="text-muted-foreground">{formatDateTime(c.doneAt)}</span>
              {:else if distance}
                <span class={distance.overdue ? 'text-destructive' : ''}>{distance.text}</span>
                <span class="block text-xs text-muted-foreground"
                  >due {formatDateTime(c.dueAt ?? '')}</span
                >
              {:else}
                <span class="text-muted-foreground">—</span>
              {/if}
            </span>
          </li>
        {/each}
      </ul>
    </section>

    <!-- Timeline -->
    <section aria-labelledby="incident-timeline" class="flex flex-col gap-4">
      <div class="flex flex-col gap-1">
        <h2 id="incident-timeline" class="text-base font-semibold">Timeline</h2>
        <p class="text-sm text-muted-foreground">
          Times in your time zone. Filling one in stops its clock.
        </p>
      </div>
      <div class="flex flex-col divide-y border-y">
        {#each TIMELINE as [key, label, hint] (key)}
          <Field.Root
            orientation="horizontal"
            class="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_16rem_auto] sm:items-center"
          >
            <div class="flex min-w-0 flex-col gap-0.5">
              <Field.Label>{label}</Field.Label>
              <Field.Description>{hint}</Field.Description>
            </div>
            <Input type="datetime-local" bind:value={times[key]} />
            <Button variant="ghost" size="sm" onclick={() => stampNow(key)}>Now</Button>
          </Field.Root>
        {/each}
        <Field.Root class="py-3 sm:max-w-md">
          <Field.Label>CERT-In acknowledgement or reference</Field.Label>
          <Input bind:value={certInReference} maxlength={120} placeholder="e.g. CERTIn-12345" />
        </Field.Root>
      </div>
      <div>
        <Button loading={saving === 'timeline'} onclick={saveTimeline}>Save timeline</Button>
      </div>
    </section>

    <!-- Scope -->
    <section aria-labelledby="incident-scope" class="flex flex-col gap-4">
      <div class="flex flex-col gap-1">
        <h2 id="incident-scope" class="text-base font-semibold">Scope</h2>
        <p class="text-sm text-muted-foreground">
          Counts, business ids and data categories only; never names, phones or emails.
        </p>
      </div>
      <Field.Root>
        <Field.Label>What happened</Field.Label>
        <Textarea bind:value={summary} rows={4} maxlength={4000} />
        <Field.Description>Goes into the owners’ notice as written.</Field.Description>
      </Field.Root>
      <div class="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Field.Root>
          <Field.Label>Affected business ids</Field.Label>
          <Textarea bind:value={businessIds} rows={4} class="font-mono text-xs" />
          <Field.Description>One per line. Unknown ids are refused.</Field.Description>
        </Field.Root>
        <div class="flex flex-col gap-1">
          <span class="text-sm font-medium">Affected businesses</span>
          <ul class="flex flex-col divide-y border-y">
            {#each i.affectedBusinesses as b (b.id)}
              <li class="py-1.5 text-sm">
                <a
                  href="/admin/businesses/{b.id}"
                  class="inline-flex min-h-11 items-center hover:underline">{b.name ?? b.id}</a
                >
              </li>
            {:else}
              <li class="py-2 text-sm text-muted-foreground">None recorded yet.</li>
            {/each}
          </ul>
        </div>
      </div>
      <div class="grid gap-5 sm:max-w-xl sm:grid-cols-2">
        <Field.Root>
          <Field.Label>Staff and owner accounts affected</Field.Label>
          <Input type="number" min="0" inputmode="numeric" bind:value={userCount} />
        </Field.Root>
        <Field.Root>
          <Field.Label>Guest records affected</Field.Label>
          <Input type="number" min="0" inputmode="numeric" bind:value={guestCount} />
        </Field.Root>
      </div>
      <fieldset class="flex flex-col gap-2">
        <legend class="pb-1 text-sm font-medium">Data involved</legend>
        <div class="grid gap-x-6 sm:grid-cols-2">
          {#each INCIDENT_DATA_CATEGORY_KEYS as key (key)}
            <Field.Root orientation="horizontal" class="min-h-11 items-center gap-3">
              <Checkbox
                checked={categories.includes(key)}
                onCheckedChange={(v: boolean) => toggleCategory(key, v)}
              />
              <Field.Label class="font-normal">{INCIDENT_DATA_CATEGORIES[key]}</Field.Label>
            </Field.Root>
          {/each}
        </div>
      </fieldset>
      <div>
        <Button loading={saving === 'scope'} onclick={saveScope}>Save scope</Button>
      </div>
    </section>

    <!-- Owner notices -->
    <section aria-labelledby="incident-notices" class="flex flex-col gap-4">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div class="flex flex-col gap-1">
          <h2 id="incident-notices" class="text-base font-semibold">Owner notices</h2>
          <p class="text-sm text-muted-foreground">
            Every owner of every affected business, one email each, each send logged.
          </p>
        </div>
        <Button
          variant="outline"
          disabled={i.affectedBusinesses.length === 0}
          onclick={() => (notifying = true)}><Icon name="mail" /> Notify owners</Button
        >
      </div>
      <ul class="flex flex-col divide-y border-y">
        {#each i.notices as n (n.id)}
          <li
            class="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 py-2.5 text-sm sm:grid-cols-[10rem_minmax(0,1fr)_auto]"
          >
            <time class="col-span-2 text-muted-foreground tabular-nums sm:col-span-1"
              >{formatDateTime(n.createdAt)}</time
            >
            <span class="min-w-0 truncate">{n.businessName ?? n.businessId ?? n.restaurantId}</span>
            <span class="text-muted-foreground">{noticeStatusLabel(n.status, n.error)}</span>
          </li>
        {:else}
          <li class="py-3 text-sm text-muted-foreground">No notices sent yet.</li>
        {/each}
      </ul>
    </section>

    <!-- Status -->
    <section aria-labelledby="incident-status" class="flex flex-col gap-4 pb-10">
      <h2 id="incident-status" class="text-base font-semibold">Status</h2>
      <Field.Root class="max-w-60">
        <Field.Label>Current status</Field.Label>
        <Select
          options={statusOptions}
          value={status}
          onValueChange={(v) => (status = v as IncidentStatus)}
        />
      </Field.Root>
      <Field.Root>
        <Field.Label>Closure notes</Field.Label>
        <Textarea bind:value={closureNotes} rows={4} maxlength={4000} />
        <Field.Description
          >Root cause, what changed so it can’t recur, follow-ups. Needed to close.</Field.Description
        >
      </Field.Root>
      <div class="flex flex-wrap items-center gap-3">
        <Button loading={saving === 'status'} onclick={saveStatus}>Save status</Button>
        {#if i.closedAt}<span class="text-sm text-muted-foreground"
            >Closed {formatDateTime(i.closedAt)}</span
          >{/if}
      </div>
    </section>

    <TenantNoticeDialog
      bind:open={notifying}
      {client}
      incident={i}
      onDone={(next) => applied(next, ['timeline'])}
    />
  {/if}
</div>
