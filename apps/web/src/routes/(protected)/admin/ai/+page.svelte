<script lang="ts">
  import {
    AI_STATUS,
    adminRevenueKeys,
    fetchAiModels,
    fetchAiProviders,
    formatDateTime,
    setAiModelEnabled,
    setAiProviderEnabled,
    syncAiModels,
    testAiProvider,
    toPresentedError,
    type AiModel,
    type AiProviderView,
  } from '@ocopus/client-core';
  import { createQuery, sectionState, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    ErrorState,
    Icon,
    StatusBadge,
    Switch,
    Table,
    toast,
  } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import UpdatedStamp from '$lib/admin/list/UpdatedStamp.svelte';
  import { listFreshness } from '$lib/admin/list/freshness.svelte';
  import { count } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa17 AI providers (PRD 18 ADM-FR-26): which providers and models the
   * assistant may use, for every business. Keys live in the API's
   * environment (only the variable's name is shown); every change is
   * audited and followed by an uncached re-read, so a default-model side
   * effect shows at once. Newly synced OpenRouter models arrive switched on
   * (AI-11), which the sync copy says.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const providers = createQuery(() => ({
    queryKey: adminRevenueKeys.aiProviders(),
    queryFn: () => fetchAiProviders(client),
    ...listFreshness,
  }));
  const models = createQuery(() => ({
    queryKey: adminRevenueKeys.aiModels(),
    queryFn: () => fetchAiModels(client),
    ...listFreshness,
  }));
  const providerSection = sectionState(
    () => providers,
    () => ({ isEmpty: (d) => d.providers.length === 0 }),
  );
  const modelSection = sectionState(
    () => models,
    () => ({ isEmpty: (d) => d.length === 0 }),
  );
  // Every change is audited: re-read every admin list, the audit log too.
  const reread = () => queryClient.invalidateQueries({ queryKey: ['admin'] });

  let busy = $state<Record<string, boolean>>({});
  async function toggleProvider(p: AiProviderView, enabled: boolean) {
    busy = { ...busy, [p.slug]: true };
    try {
      await setAiProviderEnabled(client, p.slug, enabled);
      toast.success(`${p.label} ${enabled ? 'on' : 'off'}`);
    } catch (error) {
      toast.error(`Couldn’t change ${p.label}`, { description: toPresentedError(error).message });
    } finally {
      busy = { ...busy, [p.slug]: false };
      await reread();
    }
  }

  let testing = $state<Record<string, boolean>>({});
  async function test(p: AiProviderView) {
    testing = { ...testing, [p.slug]: true };
    try {
      const r = await testAiProvider(client, p.slug);
      if (r.ok) toast.success(`${p.label} answered`);
      else
        toast.error(`${p.label} didn’t answer`, {
          description: r.error ?? AI_STATUS[r.status]?.label ?? r.status,
        });
    } catch (error) {
      toast.error(`Couldn’t test ${p.label}`, { description: toPresentedError(error).message });
    } finally {
      testing = { ...testing, [p.slug]: false };
      await reread();
    }
  }

  async function toggleModel(m: AiModel, enabled: boolean) {
    busy = { ...busy, [m.id]: true };
    try {
      await setAiModelEnabled(client, m.id, enabled);
    } catch (error) {
      toast.error(`Couldn’t change ${m.label}`, { description: toPresentedError(error).message });
    } finally {
      busy = { ...busy, [m.id]: false };
      await reread();
    }
  }

  let syncing = $state(false);
  async function sync() {
    syncing = true;
    try {
      const r = await syncAiModels(client);
      toast.success('Models synced', {
        description: `${count(r.openrouter.synced)} free OpenRouter models, ${count(r.total)} in the catalog. New ones are switched on.`,
      });
    } catch (error) {
      toast.error('Couldn’t sync models', { description: toPresentedError(error).message });
    } finally {
      syncing = false;
      await reread();
    }
  }

  const providerLabel = $derived(
    new Map((providers.data?.providers ?? []).map((p) => [p.slug, p.label])),
  );
  const grouped = $derived.by(() => {
    const out: Array<[string, AiModel[]]> = [];
    for (const m of models.data ?? []) {
      const g = out.find(([slug]) => slug === m.providerSlug);
      if (g) g[1].push(m);
      else out.push([m.providerSlug, [m]]);
    }
    return out;
  });
  const tokens = (n: number | null) =>
    n === null
      ? '—'
      : n >= 1_000_000
        ? `${(n / 1_000_000).toLocaleString('en-IN', { maximumFractionDigits: 1 })}M`
        : n >= 1000
          ? `${Math.round(n / 1000).toLocaleString('en-IN')}k`
          : String(n);
</script>

<svelte:head><title>AI providers · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-10">
  <PageHeader
    title="AI providers"
    lead="The providers and models the assistant can use, for every business. Keys are set in the API’s environment, never here."
    class="pb-0 sm:pb-0"
  >
    {#snippet actions()}
      <UpdatedStamp
        updatedAt={Math.min(providers.dataUpdatedAt, models.dataUpdatedAt)}
        fetching={providers.isFetching || models.isFetching}
        onRefresh={() => {
          void providers.refetch();
          void models.refetch();
        }}
      />
    {/snippet}
  </PageHeader>

  {#if providers.data && !providers.data.gateway.configured}
    <Alert tone="warning" title="The AI gateway isn’t set up">
      Set <code class="font-mono">{providers.data.gateway.accountEnv}</code> and
      <code class="font-mono">{providers.data.gateway.gatewayEnv}</code> in the API’s environment. Until
      then the assistant can’t reach any provider.
    </Alert>
  {/if}

  <section aria-labelledby="providers" class="flex flex-col gap-3">
    <h2 id="providers" class="text-base font-semibold text-foreground">Providers</h2>
    {#if providerSection.current.status === 'loading'}
      <TableSkeleton
        label="Loading providers"
        headers={['Provider', 'Status', 'Key', 'Models', 'Last check', 'On', '']}
        rows={4}
      />
    {:else if providerSection.current.status === 'error'}
      <ErrorState
        level={3}
        title="Couldn’t load the providers"
        message={providerSection.current.error.message}
        onRetry={() => providers.refetch()}
        retrying={providers.isFetching}
        class="items-start text-left"
      />
    {:else if providers.data}
      <Table.Root label="AI providers, in fallback order">
        <Table.Header>
          <tr class="border-b">
            <Table.Head>Provider</Table.Head>
            <Table.Head>Status</Table.Head>
            <Table.Head>Key</Table.Head>
            <Table.Head numeric>Models</Table.Head>
            <Table.Head>Last check</Table.Head>
            <Table.Head>On</Table.Head>
            <Table.Head><span class="sr-only">Test</span></Table.Head>
          </tr>
        </Table.Header>
        <Table.Body>
          {#each providers.data.providers as p (p.slug)}
            {@const st = AI_STATUS[p.status] ?? { label: p.status, tone: 'neutral' as const }}
            <Table.Row>
              <Table.Cell class="h-16 py-2">
                <span class="flex flex-col gap-0.5">
                  <span class="text-sm font-medium text-foreground">{p.label}</span>
                  <span class="text-xs text-muted-foreground">{p.modalities.join(' · ')}</span>
                </span>
              </Table.Cell>
              <Table.Cell>
                <span class="flex flex-col gap-1">
                  <StatusBadge tone={st.tone} label={st.label} />
                  {#if p.lastError && p.status === 'ERROR'}
                    <span class="max-w-56 truncate text-xs text-destructive" title={p.lastError}
                      >{p.lastError}</span
                    >
                  {/if}
                </span>
              </Table.Cell>
              <Table.Cell>
                {#if p.hasKey}
                  <span class="flex items-center gap-1.5 text-sm"
                    ><Icon name="check-circle" size={16} class="text-success" /> Set</span
                  >
                {:else}
                  <span class="flex flex-col gap-0.5 text-xs">
                    <span class="text-muted-foreground"
                      >Set <code class="font-mono text-foreground">{p.envVar}</code></span
                    >
                    <a
                      href={p.keyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      class="inline-flex min-h-11 items-center text-primary hover:underline"
                      >Get a key</a
                    >
                  </span>
                {/if}
              </Table.Cell>
              <Table.Cell numeric class="text-sm tabular-nums">{count(p.modelCount)}</Table.Cell>
              <Table.Cell class="text-xs text-muted-foreground tabular-nums"
                >{p.lastCheckAt ? formatDateTime(p.lastCheckAt) : 'Never'}</Table.Cell
              >
              <Table.Cell>
                <Switch
                  checked={p.enabled}
                  disabled={busy[p.slug]}
                  aria-label="{p.label} on"
                  onCheckedChange={(v) => toggleProvider(p, v)}
                />
              </Table.Cell>
              <Table.Cell class="text-right">
                <Button
                  variant="ghost"
                  size="sm"
                  loading={testing[p.slug]}
                  disabled={!p.hasKey}
                  onclick={() => test(p)}>Test</Button
                >
              </Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    {/if}
  </section>

  <section aria-labelledby="models" class="flex flex-col gap-3">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div class="flex flex-col gap-1">
        <h2 id="models" class="text-base font-semibold text-foreground">Models</h2>
        <p class="text-sm text-muted-foreground">
          Sync pulls OpenRouter’s free models that can use tools. New ones are switched on; ones no
          longer free are switched off.
        </p>
      </div>
      <Button variant="outline" size="sm" loading={syncing} onclick={sync}>
        <Icon name="refresh" size={16} /> Sync models
      </Button>
    </div>
    {#if modelSection.current.status === 'loading'}
      <TableSkeleton
        label="Loading models"
        headers={['Model', 'Kind', 'Context', 'Tools', 'On']}
        rows={6}
      />
    {:else if modelSection.current.status === 'error'}
      <ErrorState
        level={3}
        title="Couldn’t load the models"
        message={modelSection.current.error.message}
        onRetry={() => models.refetch()}
        retrying={models.isFetching}
        class="items-start text-left"
      />
    {:else if modelSection.current.status === 'empty'}
      <p class="border-y py-4 text-sm text-muted-foreground">
        No models yet. Sync to fetch the catalog.
      </p>
    {:else}
      {#each grouped as [slug, list] (slug)}
        <div class="flex flex-col gap-2">
          <h3 class="text-sm font-medium text-muted-foreground">
            {providerLabel.get(slug) ?? slug} · {count(list.length)}
          </h3>
          <Table.Root label="{providerLabel.get(slug) ?? slug} models">
            <Table.Header>
              <tr class="border-b">
                <Table.Head>Model</Table.Head>
                <Table.Head>Kind</Table.Head>
                <Table.Head numeric>Context</Table.Head>
                <Table.Head>Tools</Table.Head>
                <Table.Head>On</Table.Head>
              </tr>
            </Table.Header>
            <Table.Body>
              {#each list as m (m.id)}
                <Table.Row>
                  <Table.Cell class="h-14 py-2">
                    <span class="flex flex-col gap-0.5">
                      <span class="flex items-center gap-2 text-sm font-medium text-foreground">
                        {m.label}
                        {#if m.isDefault}<Badge tone="outline">Default</Badge>{/if}
                        {#if m.isFree}<Badge tone="success">Free</Badge>{/if}
                      </span>
                      <span class="font-mono text-xs text-muted-foreground">{m.modelId}</span>
                    </span>
                  </Table.Cell>
                  <Table.Cell class="text-sm capitalize">{m.modality}</Table.Cell>
                  <Table.Cell numeric class="text-sm tabular-nums"
                    >{tokens(m.contextWindow)}</Table.Cell
                  >
                  <Table.Cell class="text-sm">{m.supportsTools ? 'Yes' : 'No'}</Table.Cell>
                  <Table.Cell>
                    <Switch
                      checked={m.enabled}
                      disabled={busy[m.id]}
                      aria-label="{m.label} on"
                      onCheckedChange={(v) => toggleModel(m, v)}
                    />
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        </div>
      {/each}
    {/if}
  </section>
</div>
