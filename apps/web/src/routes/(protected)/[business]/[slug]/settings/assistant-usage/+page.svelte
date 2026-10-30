<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    agentKeys,
    fetchAgentStatus,
    fetchAgentUsage,
    formatDate,
    toPresentedError,
    toSectionState,
    type AgentUsage,
    type SectionState,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { assistantDisclosure } from '@ocopus/domain/browser';
  import {
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    PeriodStepper,
    Section,
    SegmentedControl,
    Skeleton,
    type MiniSegment,
  } from '@ocopus/ui';
  import { BarChart, type BarDatum } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import SectionView from '$lib/section/SectionView.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import { allowanceAudience, resetDate } from '$lib/assistant/allowance';
  import { blocksWholePage, stateForCode } from '$lib/assistant/states';
  import {
    USAGE_MAX_DAYS,
    USAGE_PRESETS,
    compactCount,
    fillDays,
    periodFromUrl,
    periodKeys,
    presetPeriod,
    rangeLabel,
    shortDay,
    stepPeriod,
    todayKey,
    type UsagePeriod,
  } from '$lib/assistant/usage';

  /**
   * Settings › Assistant usage (ai10, assistant brief §5.10, §7.4). Messages
   * and tokens, never money (D12). Owners choose the whole business or just
   * themselves; managers see their own and the business allowance as a
   * percentage; staff only their own (D6). What each role may see is also
   * trimmed by the server.
   */
  const ws = settingsWorkspace();
  const timezone = $derived(ws.timezone || 'Asia/Kolkata');
  const audience = $derived(allowanceAudience(ws.access.role, ws.access.isOwner));
  const owner = $derived(audience === 'owner');

  // The status carries the provider labels for the disclosure, the consent
  // date and the allowance period, which is the default range.
  const status = createQuery(() => ({
    queryKey: agentKeys.status(ws.businessId),
    queryFn: () => fetchAgentStatus(ws.client, ws.businessId),
    staleTime: 0,
    retry: false,
  }));
  const ready = $derived(status.data?.ready ? status.data : null);
  const periodBounds = $derived(
    ready?.quota
      ? periodKeys(ready.quota.business.periodStart, ready.quota.business.periodEnd, timezone)
      : null,
  );

  const today = $derived(todayKey(timezone));
  // The range waits for the status (its default is the allowance period),
  // unless the URL already names one.
  const urlHasRange = $derived(
    page.url.searchParams.has('from') && page.url.searchParams.has('to'),
  );
  const rangeKnown = $derived(urlHasRange || status.isSuccess || status.isError);
  const period = $derived<UsagePeriod>(
    periodFromUrl(page.url.searchParams, today, periodBounds?.start ?? null),
  );

  const scope = $derived<'me' | 'business'>(
    owner && page.url.searchParams.get('scope') !== 'me' ? 'business' : 'me',
  );

  const usage = createQuery(() => ({
    queryKey: agentKeys.usage(ws.businessId, scope, period.from, period.to),
    queryFn: () =>
      fetchAgentUsage(ws.client, ws.businessId, { scope, from: period.from, to: period.to }),
    enabled: rangeKnown,
    staleTime: 0,
    retry: false,
  }));

  // A refused toggle (403 on scope=business) keeps what was on screen.
  let lastGood = $state<AgentUsage | null>(null);
  $effect(() => {
    if (usage.data) lastGood = usage.data;
  });
  const section = $derived.by((): SectionState<AgentUsage> => {
    if (!rangeKnown) return { status: 'loading' };
    const state = toSectionState<AgentUsage>(
      { status: usage.status, data: usage.data, error: usage.error },
      { isEmpty: () => false },
    );
    if ((state.status === 'forbidden' || state.status === 'error') && lastGood) {
      // SectionView draws the error with Retry above the stale figures.
      return { status: 'error', error: toPresentedError(usage.error), stale: lastGood };
    }
    return state;
  });

  function setUrl(next: { from?: string; to?: string; scope?: 'me' | 'business' }) {
    const url = new URL(page.url);
    const def = presetPeriod('period', today, periodBounds?.start ?? null);
    const from = next.from ?? period.from;
    const to = next.to ?? period.to;
    if (from === def.from && to === def.to) {
      url.searchParams.delete('from');
      url.searchParams.delete('to');
    } else {
      url.searchParams.set('from', from);
      url.searchParams.set('to', to);
    }
    const s = next.scope ?? scope;
    if (owner && s === 'me') url.searchParams.set('scope', 'me');
    else url.searchParams.delete('scope');
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }

  const count = (n: number) => n.toLocaleString('en-IN');

  /**
   * The allowance as words and a bar under the lead (archetypes §3: a figure
   * carries its context). Owners see the count, managers the business share
   * as a percentage, everyone their own daily line; tokens are internal and
   * never shown (UI-0).
   */
  function allowanceOf(u: AgentUsage): { sub: string | null; segments: MiniSegment[] } {
    const b = u.quota?.business;
    const resetsOn = b ? resetDate(b.periodEnd, timezone) : null;
    if (owner && b && b.limit !== null && b.limit !== undefined && u.scope === 'business') {
      const limit = b.limit + (b.bonus ?? 0);
      const used = b.used ?? 0;
      return {
        sub: m.ai_u4_usage_of_limit({
          used: count(used),
          limit: count(limit),
          date: resetsOn ?? '',
        }),
        segments: [
          { id: 'used', label: m.ai_u4_usage_used(), value: used, display: count(used), tone: 1 },
          {
            id: 'left',
            label: m.ai_u4_usage_left(),
            value: Math.max(0, limit - used),
            display: count(Math.max(0, limit - used)),
            tone: 'muted',
            hatched: true,
          },
        ],
      };
    }
    if (owner && b && u.scope === 'business') {
      return { sub: m.ai_u4_usage_unlimited({ date: resetsOn ?? '' }), segments: [] };
    }
    if (audience === 'manager' && b && typeof b.percent === 'number') {
      return {
        sub: m.ai_u4_usage_percent({
          percent: String(Math.round(b.percent)),
          date: resetsOn ?? '',
        }),
        segments: [
          {
            id: 'used',
            label: m.ai_u4_usage_used(),
            value: b.percent,
            display: `${Math.round(b.percent)}%`,
            tone: 1,
          },
          {
            id: 'left',
            label: m.ai_u4_usage_left(),
            value: Math.max(0, 100 - b.percent),
            display: `${Math.max(0, 100 - Math.round(b.percent))}%`,
            tone: 'muted',
            hatched: true,
          },
        ],
      };
    }
    if (u.scope === 'me' && u.quota?.person) {
      return {
        sub: m.settings_usage_person_line({
          used: count(u.quota.person.used),
          limit: count(u.quota.person.limit),
        }),
        segments: [],
      };
    }
    return { sub: null, segments: [] };
  }

  /** The busiest day in the range, as context for the people tile. */
  function busiest(u: AgentUsage): { date: string; messages: number } | null {
    let top: { date: string; messages: number } | null = null;
    for (const d of u.daily) if (d.messages > 0 && (!top || d.messages > top.messages)) top = d;
    return top;
  }

  // The server refuses the assistant here (switched off for businesses, not
  // set up, plan, role): say so instead of drawing zeros (UI-0).
  const statusCode = $derived(status.data && !status.data.ready ? status.data.code : null);
  const blocked = $derived(
    statusCode && blocksWholePage(statusCode)
      ? stateForCode(statusCode, {
          canManage: ws.access.isOwner,
          tenant: ws.tenant,
          businessName: ws.name,
        })
      : null,
  );

  function barsOf(u: AgentUsage): BarDatum[] {
    return fillDays(period.from, period.to, u.daily).map((d) => ({
      id: d.date,
      label: shortDay(d.date),
      longLabel: shortDay(d.date),
      values: { messages: d.messages },
      display: {
        messages: m.settings_usage_messages_n({ count: d.messages.toLocaleString('en-IN') }),
      },
    }));
  }

  const disclosure = $derived(assistantDisclosure(ready?.providers.map((p) => p.label) ?? []));
  const acknowledgedAt = $derived(ready?.consent.acknowledgedAt ?? null);
</script>

<svelte:head
  ><title>{m.settings_head_noapp({ section: m.settings_rail_assistant_usage() })}</title
  ></svelte:head
>

<PageHeader
  class="pb-8 sm:pb-10"
  title={m.settings_rail_assistant_usage()}
  description={owner ? m.settings_usage_lead_owner() : m.settings_usage_lead_other()}
>
  {#snippet actions()}
    {#if !blocked}<PeriodStepper
        label={rangeLabel(period.from, period.to)}
        from={period.from}
        to={period.to}
        max={today}
        maxDays={USAGE_MAX_DAYS}
        presets={USAGE_PRESETS}
        activePreset={period.preset === 'custom' ? null : period.preset}
        nextDisabled={!stepPeriod(period, 1, today)}
        onPrev={() => {
          const p = stepPeriod(period, -1, today);
          if (p) setUrl(p);
        }}
        onNext={() => {
          const p = stepPeriod(period, 1, today);
          if (p) setUrl(p);
        }}
        onPreset={(id) => {
          const p = presetPeriod(id as UsagePeriod['preset'], today, periodBounds?.start ?? null);
          setUrl(p);
        }}
        onCustom={(from, to) => setUrl({ from, to })}
      />{/if}
  {/snippet}
</PageHeader>

{#if blocked}
  <!-- Nothing to count: the assistant can't be used here (switched off for
       businesses, not set up, plan or role). The state says why. -->
  <PageEmpty
    kind={blocked.kind === 'restricted' ? 'restricted' : 'locked'}
    title={blocked.title}
    description={blocked.body}
    icon={blocked.icon}
    action={blocked.action ? { label: blocked.action.label, href: blocked.action.href } : null}
  />
{:else}
  {#if owner}
    <div class="pb-8">
      <SegmentedControl
        value={scope}
        options={[
          { value: 'business', label: m.settings_usage_this_business() },
          { value: 'me', label: m.settings_usage_just_me() },
        ]}
        onValueChange={(v) => setUrl({ scope: v === 'me' ? 'me' : 'business' })}
        aria-label={m.settings_usage_whose()}
      />
    </div>
  {/if}

  <SectionView
    state={section}
    noun={m.settings_usage_noun()}
    onRetry={() => void usage.refetch()}
    retrying={usage.isFetching}
    featureHref={ws.access.sections.features.write ? `${ws.base}/features` : null}
    featureLabel={m.settings_usage_feature()}
  >
    {#snippet loading()}
      <div class="flex flex-col gap-10">
        <KpiGrid label={m.settings_usage_noun()} loading>
          {#snippet lead()}<Kpi
              emphasis="lead"
              label={m.settings_usage_messages()}
              loading
            />{/snippet}
          <Kpi label={m.ai_u4_usage_people()} loading />
        </KpiGrid>
        <Skeleton class="h-56 w-full rounded-xl" />
      </div>
    {/snippet}
    {#snippet empty()}{/snippet}
    {#snippet data(u)}
      {@const allowance = allowanceOf(u)}
      {@const top = busiest(u)}
      <div class="flex flex-col gap-10" data-testid="assistant-usage" data-scope={u.scope}>
        <KpiGrid
          label={u.scope === 'business'
            ? m.settings_usage_this_business()
            : m.settings_usage_yours()}
        >
          {#snippet lead()}
            <Kpi
              emphasis="lead"
              label={m.ai_u4_usage_messages({ range: rangeLabel(period.from, period.to) })}
              value={count(u.totals.messages)}
              sub={allowance.sub}
            >
              {#if allowance.segments.length}
                <MiniBar label={m.settings_usage_allowance()} segments={allowance.segments} />
              {/if}
            </Kpi>
          {/snippet}
          {#if u.scope === 'business' && u.totals.activePeople !== null}
            <Kpi
              label={m.ai_u4_usage_people()}
              value={count(u.totals.activePeople)}
              sub={m.settings_usage_totals_only()}
            />
          {/if}
          {#if top}
            <Kpi
              label={m.ai_u4_usage_busiest()}
              value={shortDay(top.date)}
              sub={m.settings_usage_messages_n({ count: count(top.messages) })}
            />
          {/if}
        </KpiGrid>
        <Section title={m.ai_u4_usage_by_day()}>
          {#if u.totals.messages === 0}
            <p class="text-sm text-muted-foreground" data-testid="usage-none">
              {m.settings_usage_none()}
            </p>
          {:else}
            <BarChart
              label={m.settings_usage_chart({ range: rangeLabel(period.from, period.to) })}
              data={barsOf(u)}
              series={[{ key: 'messages', label: m.settings_usage_messages(), tone: 1 }]}
              formatTick={(n) => compactCount(n)}
              class="h-56"
            />
          {/if}
        </Section>
      </div>
    {/snippet}
  </SectionView>
{/if}

<!-- The notice names the providers from status: shown once status is read,
     never with a guessed provider list. -->
{#if status.isSuccess && status.data?.ready}
  <Section
    class="mt-10"
    id="disclosure"
    title={m.settings_usage_data_title()}
    description={acknowledgedAt
      ? m.settings_usage_acknowledged({
          date: formatDate(acknowledgedAt, { timeZone: timezone }),
        })
      : undefined}
  >
    <div class="flex max-w-prose flex-col gap-3 text-sm leading-6 text-muted-foreground">
      {#each disclosure.body as paragraph, i (i)}
        <p>{paragraph}</p>
      {/each}
    </div>
  </Section>
{:else if status.isPending}
  <div class="mt-8 flex max-w-prose flex-col gap-2" aria-hidden="true">
    <Skeleton class="h-5 w-56" />
    <Skeleton class="h-4 w-full" />
    <Skeleton class="h-4 w-4/5" />
  </div>
{/if}
