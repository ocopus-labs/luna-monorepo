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
    PeriodStepper,
    SegmentedControl,
    Skeleton,
    StatStrip,
    UsageMeter,
    type Stat,
  } from '@ocopus/ui';
  import { BarChart, type BarDatum } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import { allowanceAudience, resetDate } from '$lib/assistant/allowance';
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

  const resets = $derived(
    ready?.quota ? resetDate(ready.quota.business.periodEnd, timezone) : null,
  );

  function meterOf(u: AgentUsage) {
    const b = u.quota?.business;
    if (!b) return null;
    const periodLabel = periodBounds
      ? rangeLabel(periodBounds.start, periodBounds.last)
      : undefined;
    const resetsLabel = resetDate(b.periodEnd, timezone);
    if (owner) {
      if (b.limit === null || b.limit === undefined) {
        return { mode: 'unlimited' as const, used: b.used, periodLabel, resetsLabel };
      }
      return {
        mode: 'count' as const,
        used: b.used ?? 0,
        limit: b.limit + (b.bonus ?? 0),
        bonus: b.bonus ?? 0,
        periodLabel,
        resetsLabel,
      };
    }
    if (audience === 'manager' && typeof b.percent === 'number') {
      return { mode: 'percent' as const, percent: b.percent, resetsLabel };
    }
    return null;
  }

  function statsOf(u: AgentUsage): Stat[] {
    const out: Stat[] = [
      {
        id: 'messages',
        label: m.settings_usage_messages(),
        value: u.totals.messages.toLocaleString('en-IN'),
      },
      { id: 'tokens', label: m.settings_usage_tokens(), value: compactCount(u.totals.tokens) },
    ];
    if (u.scope === 'business' && u.totals.activePeople !== null) {
      out.push({
        id: 'people',
        label: m.settings_usage_active_people(),
        value: u.totals.activePeople.toLocaleString('en-IN'),
      });
    }
    return out;
  }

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
  title={m.settings_rail_assistant_usage()}
  lead={owner ? m.settings_usage_lead_owner() : m.settings_usage_lead_other()}
>
  {#snippet actions()}
    <PeriodStepper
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
    />
  {/snippet}
</PageHeader>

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
    <!-- Mirrors the two SettingsBlocks below (title column beside content). -->
    <div class="flex flex-col" aria-hidden="true">
      {#each [0, 1] as i (i)}
        <section
          class="grid gap-x-8 gap-y-5 border-t py-8 first:border-t-0 first:pt-0 lg:grid-cols-[11rem_minmax(0,1fr)] 2xl:grid-cols-[13rem_minmax(0,1fr)] 2xl:gap-x-12"
        >
          <div class="flex flex-col gap-1.5">
            <Skeleton class="h-5 w-32" />
            <Skeleton class="h-4 w-40" />
          </div>
          {#if i === 0}
            <div class="flex flex-col gap-2.5">
              <Skeleton class="h-6 w-56" />
              <Skeleton class="h-1.5 w-full rounded-full" />
              <Skeleton class="h-4 w-64" />
            </div>
          {:else}
            <div class="flex flex-col gap-6">
              <div class="grid grid-cols-2 gap-6 sm:grid-cols-3">
                {#each [0, 1, 2] as j (j)}
                  <div class="flex flex-col gap-2">
                    <Skeleton class="h-4 w-20" />
                    <Skeleton class="h-7 w-24" />
                  </div>
                {/each}
              </div>
              <Skeleton class="h-56 w-full rounded-xl" />
            </div>
          {/if}
        </section>
      {/each}
    </div>
  {/snippet}
  {#snippet empty()}{/snippet}
  {#snippet data(u)}
    {@const meter = meterOf(u)}
    <div class="flex flex-col" data-testid="assistant-usage" data-scope={u.scope}>
      {#if meter && (u.scope === 'business' || audience === 'manager')}
        <SettingsBlock
          id="allowance"
          title={m.settings_usage_allowance()}
          description={owner
            ? m.settings_usage_allowance_owner()
            : m.settings_usage_allowance_other()}
        >
          <UsageMeter {...meter} />
        </SettingsBlock>
      {/if}

      <SettingsBlock
        id="totals"
        title={u.scope === 'business' ? m.settings_usage_this_business() : m.settings_usage_yours()}
        description={rangeLabel(period.from, period.to)}
      >
        <div class="flex flex-col gap-6">
          <StatStrip stats={statsOf(u)} />
          {#if u.scope === 'me' && u.quota?.person}
            <p class="text-sm text-foreground tabular-nums" data-testid="person-line">
              {m.settings_usage_person_line({
                used: u.quota.person.used.toLocaleString('en-IN'),
                limit: u.quota.person.limit.toLocaleString('en-IN'),
              })}
            </p>
          {/if}
          {#if u.totals.messages === 0 && u.totals.tokens === 0}
            <p class="text-sm text-muted-foreground">{m.settings_usage_none()}</p>
          {:else}
            <BarChart
              label={m.settings_usage_chart({ range: rangeLabel(period.from, period.to) })}
              data={barsOf(u)}
              series={[{ key: 'messages', label: m.settings_usage_messages(), tone: 1 }]}
              formatTick={(n) => compactCount(n)}
              class="h-56"
            />
          {/if}
          {#if u.scope === 'business'}
            <p class="text-sm text-muted-foreground">
              {m.settings_usage_totals_only()}
            </p>
          {/if}
        </div>
      </SettingsBlock>
    </div>
  {/snippet}
</SectionView>

<!-- The notice names the providers from status: shown once status is read,
     never with a guessed provider list. -->
{#if status.isSuccess}
  <div class="mt-8">
    <SettingsBlock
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
        {#if resets}
          <p>{m.settings_usage_resets({ date: resets })}</p>
        {/if}
      </div>
    </SettingsBlock>
  </div>
{:else if status.isPending}
  <div class="mt-8 flex max-w-prose flex-col gap-2" aria-hidden="true">
    <Skeleton class="h-5 w-56" />
    <Skeleton class="h-4 w-full" />
    <Skeleton class="h-4 w-4/5" />
  </div>
{/if}
