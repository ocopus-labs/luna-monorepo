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
    Button,
    DataTable,
    Icon,
    IconButton,
    PageEmpty,
    PageHeader,
    Section,
    Switch,
    actionsColumn,
    countColumn,
    createDataTable,
    renderSnippet,
    textColumn,
    toast,
    type ColumnDef,
  } from '@ocopus/ui';
  import { listFreshness, updatedWords } from '$lib/admin/list/freshness.svelte';
  import { tableStatus } from '$lib/admin/list/table-status';
  import { count } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa17 AI providers (PRD 18 ADM-FR-26; UI-4g List): which providers and
   * models the assistant may use, for every business. Keys live in the
   * API's environment: the page says whether one is configured, and names
   * the variable only in the footnote, for the engineer who sets it. Every
   * change is audited and followed by an uncached re-read, so a
   * default-model side effect shows at once. Newly synced OpenRouter models
   * arrive switched on (AI-11), which the sync copy says.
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
  const updated = updatedWords(() => Math.min(providers.dataUpdatedAt, models.dataUpdatedAt));
  const fetching = $derived(providers.isFetching || models.isFetching);
  function refreshAll() {
    void providers.refetch();
    void models.refetch();
  }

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

  async function test(p: AiProviderView) {
    const id = toast.info(`Testing ${p.label}…`);
    try {
      const r = await testAiProvider(client, p.slug);
      toast.dismiss(id);
      if (r.ok) toast.success(`${p.label} answered`);
      else
        toast.error(`${p.label} didn’t answer`, {
          description: r.error ?? AI_STATUS[r.status]?.label ?? r.status,
        });
    } catch (error) {
      toast.dismiss(id);
      toast.error(`Couldn’t test ${p.label}`, { description: toPresentedError(error).message });
    } finally {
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

  const providerRows = $derived(providers.data?.providers ?? []);
  const providerLabel = $derived(new Map(providerRows.map((p) => [p.slug, p.label])));
  const missingKeys = $derived(providerRows.filter((p) => !p.hasKey));
  const statusWord = (p: AiProviderView) => AI_STATUS[p.status]?.label ?? p.status;
  /** A short reason, cut on a word: the full error is in the test toast. */
  const shortError = (e: string) => (e.length > 70 ? `${e.slice(0, 68).replace(/\s+\S*$/, '')}…` : e);

  const providerModel = createDataTable<AiProviderView>({
    get data() {
      return providerRows;
    },
    getRowId: (p) => p.slug,
    columns: [
      textColumn<AiProviderView>({
        id: 'label',
        header: 'Provider',
        value: (p) => p.label,
        sub: (p) =>
          p.modalities.map((x, i) => (i === 0 ? x.charAt(0).toUpperCase() + x.slice(1) : x)).join(', '),
        primary: true,
        def: { enableSorting: false, size: 220 },
      }),
      textColumn<AiProviderView>({
        id: 'status',
        header: 'Status',
        value: (p) => (p.hasKey ? statusWord(p) : 'Not configured'),
        sub: (p) =>
          p.lastError && p.status === 'ERROR'
            ? shortError(p.lastError)
            : p.lastCheckAt
              ? `Checked ${formatDateTime(p.lastCheckAt)}`
              : p.hasKey
                ? 'Never checked'
                : 'No key on the server',
        def: { enableSorting: false, size: 300 },
      }),
      countColumn<AiProviderView>({
        id: 'models',
        header: 'Models',
        count: (p) => p.modelCount,
        def: { enableSorting: false, size: 100 },
      }),
      {
        id: 'enabled',
        header: 'On',
        enableSorting: false,
        size: 72,
        meta: { label: 'On' },
        cell: ({ row }) => renderSnippet(providerSwitch, row.original),
      } satisfies ColumnDef<AiProviderView>,
      actionsColumn<AiProviderView>({
        label: (p) => p.label,
        actions: (p) =>
          p.hasKey ? [{ label: 'Test now', icon: 'refresh', onSelect: () => void test(p) }] : [],
      }),
    ],
  });

  const modelRows = $derived(models.data ?? []);
  const tokens = (n: number | null) =>
    n === null
      ? null
      : n >= 1_000_000
        ? `${(n / 1_000_000).toLocaleString('en-IN', { maximumFractionDigits: 1 })}M tokens`
        : n >= 1000
          ? `${Math.round(n / 1000).toLocaleString('en-IN')}k tokens`
          : `${n} tokens`;
  const modelModel = createDataTable<AiModel>({
    get data() {
      return modelRows;
    },
    getRowId: (m) => m.id,
    features: { sorting: true },
    columns: [
      textColumn<AiModel>({
        id: 'label',
        header: 'Model',
        value: (m) => m.label,
        sub: (m) => `${providerLabel.get(m.providerSlug) ?? m.providerSlug} · ${m.modelId}`,
        tag: (m) => (m.isDefault ? 'Default' : null),
        primary: true,
        def: { size: 360 },
      }),
      textColumn<AiModel>({
        id: 'modality',
        header: 'Kind',
        value: (m) => m.modality.charAt(0).toUpperCase() + m.modality.slice(1),
        sub: (m) =>
          [m.isFree ? 'Free' : null, m.supportsTools ? null : 'No tools'].filter(Boolean).join(' · ') ||
          null,
        def: { size: 140 },
      }),
      textColumn<AiModel>({
        id: 'contextWindow',
        header: 'Context',
        value: (m) => tokens(m.contextWindow),
        def: {
          size: 140,
          sortingFn: (a, b) => (a.original.contextWindow ?? 0) - (b.original.contextWindow ?? 0),
          meta: { label: 'Context', align: 'end' },
        },
      }),
      {
        id: 'enabled',
        header: 'On',
        enableSorting: false,
        size: 72,
        meta: { label: 'On' },
        cell: ({ row }) => renderSnippet(modelSwitch, row.original),
      } satisfies ColumnDef<AiModel>,
    ],
  });
</script>

{#snippet providerSwitch(p: AiProviderView)}
  <Switch
    checked={p.enabled}
    disabled={busy[p.slug]}
    aria-label="{p.label} on"
    onCheckedChange={(v) => toggleProvider(p, v)}
  />
{/snippet}

{#snippet modelSwitch(m: AiModel)}
  <Switch
    checked={m.enabled}
    disabled={busy[m.id]}
    aria-label="{m.label} on"
    onCheckedChange={(v) => toggleModel(m, v)}
  />
{/snippet}

<svelte:head><title>AI providers · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-10">
  <PageHeader
    title="AI providers"
    description="The providers and models the assistant can use, for every business. Keys are set on the server, never here."
  >
    {#snippet meta()}{updated.words}{/snippet}
    {#snippet actions()}
      <IconButton
        icon="refresh"
        label={fetching ? 'Refreshing' : 'Refresh'}
        variant="ghost"
        size="md"
        disabled={fetching}
        onclick={refreshAll}
      />
    {/snippet}
  </PageHeader>

  {#if providers.data && !providers.data.gateway.configured}
    <Alert tone="warning" title="The AI gateway isn’t configured">
      Until an engineer configures it on the server, the assistant can’t reach any provider. The
      settings it needs are in the note under Providers.
    </Alert>
  {/if}

  <Section
    title="Providers"
    count={providers.data ? providerRows.length : null}
    description="Tried in this order. A provider is used only when it’s on and its key is configured."
  >
    <DataTable
      model={providerModel}
      label="AI providers, in fallback order"
      status={tableStatus(providerSection.current.status)}
      errorMessage="Couldn’t load the providers. The assistant keeps using the ones that were on."
      onRetry={() => providers.refetch()}
      retrying={providers.isFetching}
      skeletonRows={4}
    >
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          title="No providers"
          description="The server lists no AI providers, so the assistant is off for every business."
        />
      {/snippet}
    </DataTable>
    {#snippet footnote()}
      {#if providers.data && (missingKeys.length > 0 || !providers.data.gateway.configured)}
        <span class="flex flex-col gap-1">
          <span>For the engineer, in the API’s environment:</span>
          {#if !providers.data.gateway.configured}
            <span
              >Gateway: <code class="font-mono text-foreground"
                >{providers.data.gateway.accountEnv}</code
              >
              and
              <code class="font-mono text-foreground">{providers.data.gateway.gatewayEnv}</code
              ></span
            >
          {/if}
          {#each missingKeys as p (p.slug)}
            <span
              >{p.label}: <code class="font-mono text-foreground">{p.envVar}</code> ·
              <a
                href={p.keyUrl}
                target="_blank"
                rel="noopener noreferrer"
                class="text-primary underline-offset-2 hover:underline">get a key</a
              ></span
            >
          {/each}
        </span>
      {/if}
    {/snippet}
  </Section>

  <Section
    title="Models"
    count={models.data ? modelRows.length : null}
    description="Sync pulls OpenRouter’s free models that can use tools. New ones are switched on; ones no longer free are switched off."
  >
    {#snippet actions()}
      <Button variant="outline" loading={syncing} onclick={sync}>
        <Icon name="refresh" size={16} /> Sync models
      </Button>
    {/snippet}
    <DataTable
      model={modelModel}
      label="AI models"
      status={tableStatus(modelSection.current.status)}
      errorMessage="Couldn’t load the models. The assistant keeps using the ones that were on."
      onRetry={() => models.refetch()}
      retrying={models.isFetching}
      stickyFirstColumn
      skeletonRows={6}
    >
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          title="No models yet"
          description="Sync to fetch OpenRouter’s free models. The assistant needs at least one model that’s on."
          action={{ label: 'Sync models', icon: 'refresh', onclick: sync }}
        />
      {/snippet}
    </DataTable>
  </Section>
</div>
