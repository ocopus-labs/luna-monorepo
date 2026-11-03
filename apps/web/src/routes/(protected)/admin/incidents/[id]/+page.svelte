<script lang="ts">
  import {
    adminConsoleKeys,
    clockDistance,
    fetchAdminBusinesses,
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
    Combobox,
    DataTable,
    ErrorState,
    FactList,
    Field,
    FormSkeleton,
    Icon,
    IconButton,
    Input,
    PageEmpty,
    PageHeader,
    Section,
    Select,
    SettingRow,
    SettingsGroup,
    Skeleton,
    Textarea,
    Cell,
    createDataTable,
    namesText,
    renderComponent,
    textColumn,
    toast,
    type ColumnDef,
    type Fact,
  } from '@ocopus/ui';
  import { GanttChart, type GanttKind, type GanttLane, type GanttTask } from '@ocopus/ui/charts';
  import { page } from '$app/state';
  import TenantNoticeDialog from '$lib/admin/incidents/TenantNoticeDialog.svelte';
  import {
    CLOCK_STATE_LABELS,
    fromLocalInput,
    noticeStatusLabel,
    toLocalInput,
  } from '$lib/admin/incidents/incident-view';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * One incident (compliance PR-6, runbook §3–§7; UI-4g Detail): the facts,
   * the legal clocks as a chart (each from detection to done, or hatched to
   * its due time) with a table of countdowns, the timeline that stops them,
   * scope (businesses, counts, data categories; never names), the owners'
   * notice tool with its send log, and status with closure notes. Each
   * group saves on its own; every save is audited.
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
    ['boardIntimatedAt', 'Board told', 'The first intimation to the Data Protection Board.'],
    ['boardReportAt', 'Board report sent', 'The full report, due within 72 hours.'],
    ['tenantsNotifiedAt', 'Owners notified', 'Set by Notify owners, or by hand.'],
    ['usersNotifiedAt', 'Users notified', 'Our own users, when their data was involved.'],
  ] as const;
  type TimelineKey = (typeof TIMELINE)[number][0];

  let times = $state<Record<TimelineKey, string>>({} as Record<TimelineKey, string>);
  let certInReference = $state('');
  let summary = $state('');
  /** Affected businesses, chosen by name; the save sends their ids. */
  let affected = $state<{ id: string; name: string | null }[]>([]);
  let bizSearch = $state('');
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
      affected = i.affectedBusinesses.map((b) => ({ id: b.id, name: b.name ?? null }));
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

  const bizCandidates = createQuery(() => ({
    queryKey: adminConsoleKeys.businesses({ page: 1, search: bizSearch, picker: true }),
    queryFn: () => fetchAdminBusinesses(client, { page: 1, search: bizSearch }),
    enabled: bizSearch.trim().length >= 2,
  }));
  const bizOptions = $derived(
    (bizCandidates.data?.data ?? [])
      .filter((b) => !affected.some((a) => a.id === b.id))
      .map((b) => ({ value: b.id, label: b.name })),
  );
  function addAffected(id: string) {
    const o = bizOptions.find((x) => x.value === id);
    if (o && !affected.some((a) => a.id === id)) affected = [...affected, { id, name: o.label }];
  }

  function saveScope() {
    const ids = affected.map((b) => b.id);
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

  type Clock = SecurityIncidentDetail['clocks'][number];
  const sevParts = (s: string) => {
    const [short = s, words = null] = (INCIDENT_SEVERITY_LABELS[s as IncidentSeverity] ?? s).split(
      ' · ',
    );
    return { short, words };
  };
  const shown = (n: number | null | undefined) =>
    n === null || n === undefined ? 'not known' : n.toLocaleString('en-IN');

  const facts = $derived.by((): Fact[] => {
    const i = detail.data;
    if (!i) return [];
    const next = i.clocks
      .filter((c) => (c.state === 'due' || c.state === 'overdue') && c.dueAt)
      .sort((a, b) => Date.parse(a.dueAt ?? '') - Date.parse(b.dueAt ?? ''))[0];
    const distance = next?.dueAt ? clockDistance(next.dueAt, now.current) : null;
    return [
      {
        id: 'status',
        label: 'Status',
        value: INCIDENT_STATUS_LABELS[i.status as IncidentStatus] ?? i.status,
        sub: i.closedAt ? `Closed ${formatDateTime(i.closedAt)}` : null,
        tone: i.status === 'open' ? 'warning' : 'default',
      },
      {
        id: 'severity',
        label: 'Severity',
        value: sevParts(i.severity).short,
        sub: sevParts(i.severity).words,
        tone: i.severity === 'sev1' ? 'destructive' : 'default',
      },
      {
        id: 'next',
        label: 'Next deadline',
        value: next && distance ? distance.text : 'None running',
        sub: next?.label ?? null,
        tone: distance?.overdue ? 'destructive' : 'default',
      },
      {
        id: 'aware',
        label: 'Confirmed',
        value: formatDateTime(i.awareAt),
        sub: `Detected ${formatDateTime(i.detectedAt)}`,
      },
      {
        id: 'scope',
        label: 'Businesses',
        value: i.affectedBusinesses.length.toLocaleString('en-IN'),
        sub: `${shown(i.affectedUserCount)} accounts · ${shown(i.affectedGuestCount)} guests`,
      },
    ];
  });

  // ── The clocks as a Gantt: detection → done (solid) or → due (hatched) ──
  const KINDS: GanttKind[] = [
    { key: 'done', label: 'Done', tone: 1 },
    { key: 'due', label: 'Running', tone: 'warning' },
    { key: 'overdue', label: 'Overdue', tone: 'destructive' },
    { key: 'open', label: 'Incident', tone: 'muted' },
  ];
  const chart = $derived.by(() => {
    const i = detail.data;
    if (!i) return { lanes: [] as GanttLane[], tasks: [] as GanttTask[] };
    const from = Date.parse(i.detectedAt);
    const lanes: GanttLane[] = [{ id: 'incident', label: 'Incident' }];
    const tasks: GanttTask[] = [
      {
        id: 'incident',
        lane: 'incident',
        label: i.containedAt ? 'Detected to contained' : 'Not contained yet',
        start: i.occurredAt ? Math.min(Date.parse(i.occurredAt), from) : from,
        end: i.containedAt ? Date.parse(i.containedAt) : Math.max(now.current, from + 60_000),
        kind: 'open',
        pending: !i.containedAt,
      },
    ];
    for (const c of i.clocks) {
      if (c.state === 'not_applicable') continue;
      const end = c.doneAt ? Date.parse(c.doneAt) : c.dueAt ? Date.parse(c.dueAt) : null;
      if (end === null || end <= from) continue;
      lanes.push({ id: c.key, label: c.label });
      tasks.push({
        id: c.key,
        lane: c.key,
        label: c.state === 'done' ? 'Done' : c.state === 'overdue' ? 'Overdue' : 'Due',
        start: from,
        end,
        kind: c.state,
        pending: c.state !== 'done',
      });
    }
    return { lanes, tasks };
  });

  // Clocks that don't apply leave the table for one sentence under it.
  const clocksShown = $derived(
    (detail.data?.clocks ?? []).filter((c) => c.state !== 'not_applicable'),
  );
  const clocksFolded = $derived(
    (detail.data?.clocks ?? []).filter((c) => c.state === 'not_applicable'),
  );
  const clockModel = createDataTable<Clock>({
    get data() {
      return clocksShown;
    },
    getRowId: (c) => c.key,
    columns: [
      textColumn<Clock>({
        id: 'label',
        header: 'Deadline',
        value: (c) => (c.statutory ? `${c.label} (by law)` : c.label),
        sub: (c) => c.note ?? c.basis,
        primary: true,
        def: { size: 400 },
      }),
      // Exceptions only: the When column already says done or due.
      {
        id: 'state',
        header: 'State',
        enableSorting: false,
        size: 140,
        meta: { label: 'State' },
        cell: ({ row }) =>
          renderComponent(Cell, {
            value: row.original.state === 'overdue' ? CLOCK_STATE_LABELS.overdue : null,
            tone: 'destructive',
          }),
      } satisfies ColumnDef<Clock>,
      textColumn<Clock>({
        id: 'when',
        header: 'When',
        value: (c) => {
          if (c.state === 'done' && c.doneAt) return formatDateTime(c.doneAt);
          if (c.dueAt && c.state !== 'not_applicable')
            return clockDistance(c.dueAt, now.current).text;
          return null;
        },
        sub: (c) => (c.state !== 'done' && c.dueAt ? `Due ${formatDateTime(c.dueAt)}` : null),
        def: { size: 200 },
      }),
    ],
  });

  type Notice = SecurityIncidentDetail['notices'][number];
  const noticeModel = createDataTable<Notice>({
    get data() {
      return detail.data?.notices ?? [];
    },
    getRowId: (n) => n.id,
    columns: [
      textColumn<Notice>({
        id: 'business',
        header: 'Business',
        value: (n) => n.businessName ?? 'A business that was removed',
        primary: true,
        def: { size: 320 },
      }),
      textColumn<Notice>({
        id: 'status',
        header: 'Outcome',
        // Exceptions only: a sent notice says nothing here.
        value: (n) => (n.status === 'sent' ? null : noticeStatusLabel(n.status, n.error)),
        def: { size: 220 },
      }),
      textColumn<Notice>({
        id: 'createdAt',
        header: 'Sent',
        value: (n) => formatDateTime(n.createdAt),
        def: { size: 180 },
      }),
    ],
  });
</script>

<svelte:head
  ><title>{detail.data?.reference ?? 'Incident'} · Admin · {env.PUBLIC_APP_NAME}</title
  ></svelte:head
>

<div class="flex flex-col gap-10 pb-10">
  {#if section.current.status === 'loading'}
    <div class="flex flex-col gap-8">
      <PageHeader title="Incident" back={{ href: '/admin/incidents', label: 'Incidents' }} />
      <FactList label="Incident facts" facts={[]} loading skeleton={5} />
    </div>
    <div class="flex flex-col gap-3" aria-hidden="true">
      <Skeleton class="h-5 w-28" /><Skeleton class="h-56 w-full" />
    </div>
    <FormSkeleton rows={6} />
  {:else if section.current.status === 'error'}
    <PageHeader title="Incident" back={{ href: '/admin/incidents', label: 'Incidents' }} />
    <ErrorState
      level={2}
      title="Couldn’t load this incident"
      message="{section.current.error
        .message} Its clocks keep running: follow the runbook while this loads."
      onRetry={() => detail.refetch()}
      retrying={detail.isFetching}
    />
  {:else if detail.data}
    {@const i = detail.data}
    <div class="flex flex-col gap-8">
      <PageHeader title={i.title} back={{ href: '/admin/incidents', label: 'Incidents' }}>
        {#snippet status()}{#if i.drill}<Badge tone="info">Drill</Badge>{/if}{/snippet}
        {#snippet meta()}{i.reference} · {INCIDENT_CATEGORIES[i.category as IncidentCategory] ??
            i.category} · {INCIDENT_LUNA_ROLE_LABELS[i.lunaRole as IncidentLunaRole] ??
            i.lunaRole}{/snippet}
        {#snippet actions()}
          <Button
            variant="outline"
            disabled={i.affectedBusinesses.length === 0}
            onclick={() => (notifying = true)}><Icon name="mail" size={16} /> Notify owners</Button
          >
        {/snippet}
      </PageHeader>
      <FactList label="Incident facts" {facts} />
    </div>

    <Section
      title="Deadlines"
      description="Each clock runs from detection. Solid bars are done; hatched bars run to their due time."
    >
      <div class="flex flex-col gap-6">
        <GanttChart
          label="Incident deadlines"
          lanes={chart.lanes}
          tasks={chart.tasks}
          kinds={KINDS}
          timeZone="Asia/Kolkata"
          now={now.current}
          pendingLabel="Not done yet"
          laneLabel="Deadline"
        />
        <DataTable
          model={clockModel}
          label="Deadlines"
          folded={clocksFolded.length
            ? `Doesn’t apply here: ${namesText(
                clocksFolded.map((c) => c.label),
                5,
              )}.`
            : null}
        >
          {#snippet empty()}
            <PageEmpty kind="first-run" level={3} title="No legal clock applies to this incident" />
          {/snippet}
        </DataTable>
      </div>
      {#snippet footnote()}Chart times are India time. Filling in a time under Timeline stops its
        clock.{/snippet}
    </Section>

    <SettingsGroup
      title="Timeline"
      description="Times in your time zone. Filling one in stops its clock."
    >
      {#each TIMELINE as [key, label, hint] (key)}
        <SettingRow {label} description={hint}>
          {#snippet control()}
            <div class="flex items-center gap-2">
              <Input
                type="datetime-local"
                bind:value={times[key]}
                aria-label={label}
                class="w-56"
              />
              <Button variant="ghost" onclick={() => stampNow(key)}>Now</Button>
            </div>
          {/snippet}
        </SettingRow>
      {/each}
      <SettingRow
        label="CERT-In acknowledgement"
        description="The reference CERT-In sends back, if any."
      >
        {#snippet control()}
          <Input
            bind:value={certInReference}
            maxlength={120}
            aria-label="CERT-In acknowledgement"
            class="w-56"
          />
        {/snippet}
      </SettingRow>
      {#snippet footnote()}
        <Button variant="outline" loading={saving === 'timeline'} onclick={saveTimeline}
          >Save timeline</Button
        >
      {/snippet}
    </SettingsGroup>

    <SettingsGroup
      title="Scope"
      description="Counts, businesses and data categories only; never names, phones or emails."
    >
      <SettingRow
        label="What happened"
        description="Goes into the owners’ notice as written."
        layout="stacked"
      >
        {#snippet control()}
          <Textarea bind:value={summary} rows={4} maxlength={4000} aria-label="What happened" />
        {/snippet}
      </SettingRow>
      <SettingRow
        label="Affected businesses"
        description="Search by name. Each business’s owners get the notice."
        layout="stacked"
      >
        {#snippet control()}
          <div class="flex flex-col gap-2">
            <Combobox
              options={bizOptions}
              value=""
              placeholder="Search businesses by name"
              emptyText={bizSearch.trim().length < 2
                ? 'Type at least 2 characters'
                : 'No matching business'}
              onSearch={(q) => (bizSearch = q)}
              onValueChange={addAffected}
            />
            {#if affected.length > 0}
              <ul class="flex flex-col divide-y border-y" aria-label="Affected businesses">
                {#each affected as b (b.id)}
                  <li class="flex min-h-11 items-center justify-between gap-3 text-sm">
                    <a href="/admin/businesses/{b.id}" class="hover:underline"
                      >{b.name ?? 'A removed business'}</a
                    >
                    <IconButton
                      icon="close"
                      label="Remove {b.name ?? 'this business'}"
                      variant="ghost"
                      size="md"
                      onclick={() => (affected = affected.filter((a) => a.id !== b.id))}
                    />
                  </li>
                {/each}
              </ul>
            {/if}
          </div>
        {/snippet}
      </SettingRow>
      <SettingRow label="Staff and owner accounts affected">
        {#snippet control()}
          <Input
            type="number"
            min="0"
            inputmode="numeric"
            bind:value={userCount}
            aria-label="Staff and owner accounts affected"
            class="w-28 text-right"
          />
        {/snippet}
      </SettingRow>
      <SettingRow label="Guest records affected">
        {#snippet control()}
          <Input
            type="number"
            min="0"
            inputmode="numeric"
            bind:value={guestCount}
            aria-label="Guest records affected"
            class="w-28 text-right"
          />
        {/snippet}
      </SettingRow>
      <SettingRow label="Data involved" layout="stacked">
        {#snippet control()}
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
        {/snippet}
      </SettingRow>
      {#snippet footnote()}
        <Button variant="outline" loading={saving === 'scope'} onclick={saveScope}
          >Save scope</Button
        >
      {/snippet}
    </SettingsGroup>

    <Section
      title="Owner notices"
      count={i.notices.length || null}
      description="Every owner of every affected business, one email each, each send logged."
    >
      <DataTable model={noticeModel} label="Owner notices">
        {#snippet empty()}
          <PageEmpty
            kind="first-run"
            level={3}
            title="No notices sent yet"
            description={i.affectedBusinesses.length === 0
              ? 'Add the affected businesses under Scope first; then Notify owners sends each owner one email.'
              : 'Notify owners sends each owner of the affected businesses one email, and logs it here.'}
          />
        {/snippet}
      </DataTable>
    </Section>

    <SettingsGroup title="Status" description="Closing needs closure notes.">
      <SettingRow label="Current status">
        {#snippet control()}
          <Select
            options={statusOptions}
            value={status}
            aria-label="Current status"
            class="w-48"
            onValueChange={(v) => (status = v as IncidentStatus)}
          />
        {/snippet}
      </SettingRow>
      <SettingRow
        label="Closure notes"
        description="Root cause, what changed so it can’t recur, follow-ups."
        layout="stacked"
      >
        {#snippet control()}
          <Textarea
            bind:value={closureNotes}
            rows={4}
            maxlength={4000}
            aria-label="Closure notes"
          />
        {/snippet}
      </SettingRow>
      {#snippet footnote()}
        <Button variant="outline" loading={saving === 'status'} onclick={saveStatus}
          >Save status</Button
        >
      {/snippet}
    </SettingsGroup>

    <TenantNoticeDialog
      bind:open={notifying}
      {client}
      incident={i}
      onDone={(next) => applied(next, ['timeline'])}
    />
  {/if}
</div>
