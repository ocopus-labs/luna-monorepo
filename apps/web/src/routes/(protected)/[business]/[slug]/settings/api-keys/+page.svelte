<script lang="ts">
  import {
    fetchApiKeyActivity,
    fetchApiKeyCatalogue,
    fetchApiKeys,
    formatDate,
    formatTime,
    mcpEndpointUrl,
    parseApiKeyCatalogue,
    revokeApiKey,
    rotateApiKey,
    settingsKeys,
    toPresentedError,
    type ApiKeyRow,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    ActivityList,
    Alert,
    Button,
    ConfirmDialog,
    CopyButton,
    DropdownMenu,
    EmptyState,
    Field,
    Icon,
    IconButton,
    Input,
    Skeleton,
    Table,
    toast,
    type ActivityEntry,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import { publicEnv } from '$lib/env';
  import CreateKeyDialog from '$lib/settings/api-keys/CreateKeyDialog.svelte';
  import RevealKeyDialog from '$lib/settings/api-keys/RevealKeyDialog.svelte';
  import SetExpiryDialog from '$lib/settings/api-keys/SetExpiryDialog.svelte';
  import McpSnippet from '$lib/settings/api-keys/McpSnippet.svelte';
  import {
    accessSummary,
    activitySentence,
    canRevokeInactive,
    expiryText,
    grantLabel,
    inactiveText,
    lastUsedText,
    mcpServerName,
    refusalOf,
  } from '$lib/settings/api-keys/present';

  /**
   * Settings › API keys (ai11–ai15, ai-assistant-api-keys brief §5.12–5.16).
   * Owners see and revoke every key; managers their own. The cap, labels and
   * refusals come from the server (BE-KEY-03/10). A raw key exists only in
   * `reveal` below, from the create or rotate response until the reveal
   * dialog closes; it never reaches a store, the URL or storage.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const access = $derived(ws.access);
  const owner = $derived(access.isOwner);
  const me = $derived((page.data as { user?: { id: string } }).user?.id ?? '');

  let online = $state(typeof navigator === 'undefined' ? true : navigator.onLine);
  $effect(() => {
    const up = () => (online = true);
    const down = () => (online = false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  });

  const keys = createQuery(() => ({
    queryKey: settingsKeys.apiKeys(ws.businessId),
    queryFn: () => fetchApiKeys(ws.client, ws.businessId),
    staleTime: 0,
  }));
  const catalogueQuery = createQuery(() => ({
    queryKey: settingsKeys.apiKeyCatalogue(ws.businessId),
    queryFn: () => fetchApiKeyCatalogue(ws.client, ws.businessId),
    staleTime: 5 * 60_000,
  }));
  const activity = createQuery(() => ({
    queryKey: settingsKeys.apiKeyActivity(ws.businessId),
    queryFn: () => fetchApiKeyActivity(ws.client, ws.businessId),
    staleTime: 0,
  }));

  // Labels never block the page: the domain table stands in until (or if) the server's arrives.
  const catalogue = $derived(catalogueQuery.data ?? parseApiKeyCatalogue(null, ws.type));
  const scopeLabel = (id: string) => grantLabel(catalogue, id);

  const list = $derived(keys.data);
  const active = $derived((list?.keys ?? []).filter((k) => k.isActive));
  const inactive = $derived((list?.keys ?? []).filter((k) => !k.isActive));
  const limit = $derived(list?.limit ?? catalogue.limit);
  const atCap = $derived(!!list && list.activeCount >= limit);
  const mine = (k: ApiKeyRow) => k.userId === me;
  // The shell's plan flag can lag a plan change by a few minutes; the key
  // list is read live, so a key stopped for the plan settles it.
  const planOff = $derived(
    !access.apiKeysPlan || (list?.keys ?? []).some((k) => k.inactiveReason === 'plan'),
  );
  const noExpiry = $derived(active.filter((k) => !k.expiresAt && (owner || mine(k))));

  const createBlocked = $derived(
    !access.apiKeysCreate || planOff
      ? 'plan'
      : access.graceReadOnly
        ? 'grace'
        : atCap
          ? 'cap'
          : !online
            ? 'offline'
            : null,
  );

  const date = (v: string | null) => (v ? formatDate(v, { timeZone: ws.timezone }) : '');
  const refresh = () =>
    Promise.all([
      ws.queryClient.invalidateQueries({ queryKey: settingsKeys.apiKeys(ws.businessId) }),
      ws.queryClient.invalidateQueries({ queryKey: settingsKeys.apiKeyActivity(ws.businessId) }),
    ]);

  const mcpUrl = $derived(
    mcpEndpointUrl(env.PUBLIC_API_BASE || (typeof location !== 'undefined' ? location.origin : '')),
  );
  const serverName = $derived(mcpServerName(ws.slug));

  // ── Dialogs ──────────────────────────────────────────────────────────
  let createOpen = $state(false);
  let reveal = $state<{ secret: string; name: string; event: 'created' | 'rotated' } | null>(null);
  let expiryTarget = $state<ApiKeyRow | null>(null);

  let busy = $state(false);
  let actionError = $state<string | null>(null);

  let revoking = $state<ApiKeyRow | null>(null);
  let revokeOpen = $state(false);
  let typed = $state('');
  const typedOk = $derived(!revoking?.destructive || typed.trim() === revoking.name);

  function askRevoke(k: ApiKeyRow) {
    actionError = null;
    typed = '';
    revoking = k;
    revokeOpen = true;
  }
  async function revoke() {
    if (!revoking || !typedOk) return;
    busy = true;
    actionError = null;
    try {
      await revokeApiKey(ws.client, ws.businessId, revoking.id);
      revokeOpen = false;
      toast.success(`Revoked ${revoking.name}`);
      await refresh();
    } catch (error) {
      actionError = toPresentedError(error).message;
    } finally {
      busy = false;
    }
  }

  let rotating = $state<ApiKeyRow | null>(null);
  let rotateOpen = $state(false);
  function askRotate(k: ApiKeyRow) {
    actionError = null;
    rotating = k;
    rotateOpen = true;
  }
  async function rotate() {
    if (!rotating) return;
    busy = true;
    actionError = null;
    try {
      const { key } = await rotateApiKey(ws.client, ws.businessId, rotating.id);
      rotateOpen = false;
      reveal = { secret: key, name: rotating.name, event: 'rotated' };
      await refresh();
    } catch (error) {
      const r = refusalOf(error, scopeLabel, limit);
      actionError =
        r.kind === 'plan' || r.kind === 'grant' || r.kind === 'role'
          ? `${r.message} Your existing key still works.`
          : r.message;
    } finally {
      busy = false;
    }
  }

  const canRotate = (k: ApiKeyRow) =>
    mine(k) && access.apiKeysCreate && !planOff && !access.graceReadOnly;
  const canRevoke = (k: ApiKeyRow) => owner || mine(k);
  const canSetExpiry = (k: ApiKeyRow) => !k.expiresAt && (owner || mine(k));
  const hasActions = (k: ApiKeyRow) => canRotate(k) || canRevoke(k) || canSetExpiry(k);

  const activityEntries = $derived<ActivityEntry[]>(
    (activity.data ?? []).map((item) => ({
      id: item.id,
      at: item.at,
      time: formatTime(item.at, { timeZone: ws.timezone }),
      text: activitySentence(item),
      detail: [
        formatDate(item.at, { timeZone: ws.timezone }),
        item.keyPrefix && item.keyPrefix !== 'pos_k_' ? `${item.keyPrefix}…` : null,
      ]
        .filter(Boolean)
        .join(' · '),
      emphasis: item.action === 'revoked',
    })),
  );
</script>

<svelte:head><title>API keys · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader
  title="API keys"
  lead="Keys let other software and AI tools act on {ws.name} through the API and MCP. Actions are recorded as the person who created the key. Give each key only what it needs."
>
  {#snippet actions()}
    {#if access.apiKeysCreate && list && !planOff}
      <Button
        onclick={() => (createOpen = true)}
        disabled={createBlocked !== null}
        data-testid="create-key"
      >
        <Icon name="plus" size={16} />New key
      </Button>
    {/if}
  {/snippet}
</PageHeader>

<div class="flex flex-col gap-3 pb-6 empty:hidden" data-testid="key-notices">
  {#if planOff}
    <Alert tone="info" title="API access and MCP are part of Enterprise">
      {owner
        ? 'Existing keys stay listed and can be revoked. Upgrade to create new ones.'
        : 'Existing keys stay listed and can be revoked. Ask the owner about upgrading.'}
      {#snippet actions()}
        {#if owner}<Button variant="outline" size="sm" href="{ws.base}/billing">See plans</Button
          >{/if}
      {/snippet}
    </Alert>
  {:else if access.graceReadOnly}
    <Alert tone="warning" title="Keys are read-only for now">
      The plan is in its grace period. Keys work read-only and new keys can’t be created. Revoking
      still works.
    </Alert>
  {:else if atCap && access.apiKeysCreate}
    <Alert tone="info" title="Key limit reached">
      This business has {list?.activeCount} of {limit} active keys. Revoke one to create another. Expired
      keys don’t count.
    </Alert>
  {/if}
  {#if !online}
    <Alert tone="warning"
      >You’re offline. Creating and rotating keys is off until you reconnect.</Alert
    >
  {/if}
  {#if noExpiry.length > 0}
    <Alert
      tone="warning"
      title={noExpiry.length === 1
        ? '1 key has no expiry'
        : `${noExpiry.length} keys have no expiry`}
    >
      {noExpiry.length === 1 ? `“${noExpiry[0]?.name}” was` : 'They were'} made before expiry was required
      and keep working until revoked. Set one so a lost key can’t work forever.
      {#snippet actions()}
        {#if noExpiry.length === 1 && noExpiry[0]}
          {@const k = noExpiry[0]}
          <Button variant="outline" size="sm" onclick={() => (expiryTarget = k)}>Set expiry</Button>
        {/if}
      {/snippet}
    </Alert>
  {/if}
</div>

{#if keys.isError}
  <SectionError
    what="API keys"
    message={toPresentedError(keys.error).message}
    onRetry={() => keys.refetch()}
    retrying={keys.isFetching}
  />
{:else if !list}
  <SettingsBlock id="active-keys" title="Active keys" stacked>
    <div class="flex flex-col divide-y border-y" aria-busy="true">
      <span class="sr-only">Loading API keys…</span>
      {#each [0, 1, 2] as i (i)}
        <div class="flex items-center gap-6 py-4" aria-hidden="true">
          <div class="flex flex-1 flex-col gap-2">
            <Skeleton class="h-4 w-40" /><Skeleton class="h-3.5 w-28" /><Skeleton
              class="h-3.5 w-56 max-w-full"
            />
          </div>
          <Skeleton class="hidden h-4 w-20 md:block" />
          <Skeleton class="hidden h-4 w-20 md:block" />
          <Skeleton class="size-9 rounded-lg" />
        </div>
      {/each}
    </div>
  </SettingsBlock>
{:else}
  <SettingsBlock
    id="active-keys"
    title="Active keys"
    stacked
    description={planOff
      ? 'Keys don’t work without API access. They stay listed so you can revoke them.'
      : owner
        ? `${list.activeCount} of ${limit} keys in use.`
        : `Your keys: ${active.filter(mine).length}. Owners see every key in the business.`}
  >
    {#if active.length === 0 && inactive.length > 0}
      <p class="border-y py-4 text-sm text-muted-foreground" data-testid="no-working-keys">
        No working keys. {planOff
          ? 'They’re listed under Inactive.'
          : 'Inactive keys are listed below.'}
      </p>
    {:else if active.length === 0}
      <EmptyState
        level={3}
        align="start"
        icon="key"
        title="No keys yet"
        description={access.apiKeysCreate && !planOff
          ? 'Create one when you connect accounting software, a booking tool or an AI assistant.'
          : 'Keys you create appear here.'}
        class="py-6"
      >
        {#snippet actions()}
          {#if access.apiKeysCreate && !planOff}
            <Button onclick={() => (createOpen = true)} disabled={createBlocked !== null}
              >New key</Button
            >
          {/if}
        {/snippet}
      </EmptyState>
    {:else}
      <div class="hidden md:block" data-testid="active-key-table">
        <Table.Root label="Active API keys">
          <Table.Header>
            <Table.Row>
              <Table.Head>Key</Table.Head>
              {#if owner}<Table.Head>Created by</Table.Head>{/if}
              <Table.Head>Last used</Table.Head>
              <Table.Head>Expires</Table.Head>
              <Table.Head class="w-12"><span class="sr-only">Actions</span></Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each active as k (k.id)}
              {@const exp = expiryText(k.expiresAt)}
              <Table.Row>
                <Table.Cell class="py-3 align-top">
                  <div class="flex min-w-0 flex-col gap-0.5">
                    <span class="font-medium text-foreground">{k.name}</span>
                    <span class="font-mono text-xs text-muted-foreground">{k.keyPrefix}…</span>
                    <span class="text-xs text-muted-foreground">{accessSummary(k, scopeLabel)}</span
                    >
                    {#if k.destructive}
                      <span class="text-xs font-medium text-warning-soft-foreground"
                        >Includes destructive actions</span
                      >
                    {/if}
                  </div>
                </Table.Cell>
                {#if owner}
                  <Table.Cell class="py-3 align-top text-sm text-foreground">
                    {k.userName || k.userEmail || 'Former member'}
                  </Table.Cell>
                {/if}
                <Table.Cell class="py-3 align-top text-sm text-muted-foreground">
                  <span title={k.lastUsedIp ? `From ${k.lastUsedIp}` : undefined}
                    >{lastUsedText(k.lastUsedAt)}</span
                  >
                </Table.Cell>
                <Table.Cell class="py-3 align-top text-sm">
                  {#if !k.expiresAt && (owner || mine(k))}
                    <Button
                      variant="link"
                      size="sm"
                      class="h-auto p-0 text-warning-soft-foreground"
                      onclick={() => (expiryTarget = k)}>No expiry, set one</Button
                    >
                  {:else}
                    <span
                      class={exp.tone === 'warning'
                        ? 'font-medium text-warning-soft-foreground'
                        : exp.tone === 'destructive'
                          ? 'font-medium text-destructive'
                          : 'text-muted-foreground'}
                      title={k.expiresAt ? date(k.expiresAt) : undefined}>{exp.text}</span
                    >
                  {/if}
                </Table.Cell>
                <Table.Cell class="py-2 align-top">
                  {#if hasActions(k)}{@render rowMenu(k)}{/if}
                </Table.Cell>
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      </div>
      <ul class="flex flex-col divide-y border-y md:hidden" data-testid="active-key-list">
        {#each active as k (k.id)}
          {@const exp = expiryText(k.expiresAt)}
          <li class="flex items-start gap-3 py-4">
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <span class="text-sm font-medium text-foreground">{k.name}</span>
              <span class="font-mono text-xs text-muted-foreground">{k.keyPrefix}…</span>
              <span class="text-xs text-muted-foreground">{accessSummary(k, scopeLabel)}</span>
              {#if k.destructive}
                <span class="text-xs font-medium text-warning-soft-foreground"
                  >Includes destructive actions</span
                >
              {/if}
              <p class="text-xs leading-5 text-muted-foreground">
                {#if owner}By {k.userName || k.userEmail || 'a former member'} ·
                {/if}Used {lastUsedText(k.lastUsedAt).toLowerCase()}
                ·
                {#if !k.expiresAt}
                  <span class="font-medium text-warning-soft-foreground">No expiry</span>
                {:else}
                  <span
                    class={exp.tone === 'warning'
                      ? 'font-medium text-warning-soft-foreground'
                      : exp.tone === 'destructive'
                        ? 'font-medium text-destructive'
                        : ''}>Expires {exp.text}</span
                  >
                {/if}
              </p>
            </div>
            {#if hasActions(k)}{@render rowMenu(k)}{/if}
          </li>
        {/each}
      </ul>
    {/if}

    <details class="group text-sm">
      <summary
        class="flex min-h-11 cursor-pointer list-none items-center gap-2 font-medium text-foreground [&::-webkit-details-marker]:hidden"
      >
        <Icon
          name="chevron-right"
          size={16}
          class="transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        When does a key stop working?
      </summary>
      <ul
        class="ml-6 flex list-disc flex-col gap-1.5 pb-2 text-muted-foreground marker:text-border"
      >
        <li>When it’s revoked, or replaced by rotating it.</li>
        <li>When it expires. Every key has an expiry, a year at most.</li>
        <li>
          When the person who created it leaves the business or is no longer an owner or manager.
        </li>
        <li>When the plan no longer includes API access, or the business is suspended.</li>
        <li>
          A key can’t use features that are turned off, and never more than its creator can do now.
          During a grace period it can only read.
        </li>
      </ul>
    </details>
  </SettingsBlock>

  {#if inactive.length}
    <SettingsBlock
      id="inactive-keys"
      title="Inactive"
      stacked
      description="Keys that no longer work, shown for 90 days."
    >
      <ul class="flex flex-col divide-y border-y" data-testid="inactive-key-list">
        {#each inactive as k (k.id)}
          <li class="flex items-start gap-3 py-3.5">
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <div class="flex flex-wrap items-baseline gap-x-2">
                <span class="text-sm font-medium text-muted-foreground">{k.name}</span>
                <span class="font-mono text-xs text-muted-foreground">{k.keyPrefix}…</span>
              </div>
              <p class="text-sm text-foreground">{inactiveText(k, ws.timezone)}</p>
              {#if owner && (k.userName || k.userEmail)}
                <p class="text-xs text-muted-foreground">Created by {k.userName || k.userEmail}</p>
              {/if}
            </div>
            {#if canRevokeInactive(k) && canRevoke(k)}
              <Button variant="destructive-ghost" size="sm" onclick={() => askRevoke(k)}
                >Revoke</Button
              >
            {/if}
          </li>
        {/each}
      </ul>
    </SettingsBlock>
  {/if}

  <SettingsBlock
    id="mcp"
    title="Connect an AI tool"
    description="Point an MCP client at this address and give it one of your keys."
  >
    <Field.Root>
      <Field.Label>MCP address</Field.Label>
      <div class="flex min-w-0 items-center gap-2">
        <Input value={mcpUrl} readonly class="font-mono text-sm" />
        <CopyButton value={mcpUrl} label="Copy" aria-label="Copy MCP address" />
      </div>
    </Field.Root>
    <McpSnippet url={mcpUrl} {serverName} />
  </SettingsBlock>

  <SettingsBlock
    id="key-activity"
    title="Recent key activity"
    description="Who created, rotated and revoked keys."
  >
    {#if activity.isError}
      <p class="text-sm text-muted-foreground">
        Couldn’t load the activity. <Button
          variant="link"
          size="sm"
          class="h-auto p-0"
          onclick={() => activity.refetch()}>Retry</Button
        >
      </p>
    {:else if !activity.data}
      <div class="flex flex-col gap-3" aria-busy="true">
        <span class="sr-only">Loading activity…</span>
        {#each [0, 1, 2] as i (i)}<Skeleton class="h-4 w-80 max-w-full" />{/each}
      </div>
    {:else if activityEntries.length === 0}
      <p class="text-sm text-muted-foreground">Nothing yet.</p>
    {:else}
      <ActivityList entries={activityEntries} initial={6} label="Recent key activity" />
    {/if}
  </SettingsBlock>
{/if}

{#snippet rowMenu(k: ApiKeyRow)}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <IconButton {...props} icon="more" size="sm" variant="ghost" label="Actions for {k.name}" />
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end">
      {#if canRotate(k)}
        <DropdownMenu.Item onSelect={() => askRotate(k)} disabled={!online}
          ><Icon name="refresh" size={16} />Rotate</DropdownMenu.Item
        >
      {/if}
      {#if canSetExpiry(k)}
        <DropdownMenu.Item onSelect={() => (expiryTarget = k)}
          ><Icon name="date" size={16} />Set expiry</DropdownMenu.Item
        >
      {/if}
      {#if canRevoke(k)}
        {#if canRotate(k) || canSetExpiry(k)}<DropdownMenu.Separator />{/if}
        <DropdownMenu.Item onSelect={() => askRevoke(k)} class="text-destructive"
          ><Icon name="trash" size={16} />Revoke</DropdownMenu.Item
        >
      {/if}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
{/snippet}

<CreateKeyDialog
  bind:open={createOpen}
  {ws}
  {catalogue}
  {online}
  onCreated={(created) => {
    reveal = { secret: created.secret, name: created.name, event: 'created' };
    void refresh();
  }}
/>

<RevealKeyDialog
  secret={reveal?.secret ?? ''}
  keyName={reveal?.name ?? ''}
  event={reveal?.event ?? 'created'}
  url={mcpUrl}
  {serverName}
  onClose={() => (reveal = null)}
/>

<SetExpiryDialog
  bind:target={expiryTarget}
  {ws}
  maxDays={catalogue.maxExpiryDays}
  onDone={() => void refresh()}
/>

<ConfirmDialog
  bind:open={revokeOpen}
  title={revoking ? `Revoke ${revoking.name}?` : 'Revoke key?'}
  description={revoking
    ? `Requests using ${revoking.keyPrefix}… will be refused immediately and any connected AI tool will disconnect. This can’t be undone.`
    : ''}
  confirmLabel="Revoke key"
  tone="destructive"
  {busy}
  confirmDisabled={!typedOk}
  onConfirm={revoke}
>
  {#if revoking?.destructive}
    <Field.Root>
      <Field.Label>Type <span class="font-mono">{revoking.name}</span> to confirm</Field.Label>
      <Input bind:value={typed} autocomplete="off" />
      <Field.Description>This key can delete, refund and cancel.</Field.Description>
    </Field.Root>
  {/if}
  {#if actionError}<p class="text-sm font-medium text-destructive" role="alert">
      {actionError}
    </p>{/if}
</ConfirmDialog>

<ConfirmDialog
  bind:open={rotateOpen}
  title={rotating ? `Rotate ${rotating.name}?` : 'Rotate key?'}
  description="The current key stops working as soon as the new one is created. Update the software using it right away. The new key keeps the same access and lifetime."
  confirmLabel="Rotate key"
  {busy}
  confirmDisabled={!online}
  onConfirm={rotate}
>
  {#if actionError}<p class="text-sm font-medium text-destructive" role="alert">
      {actionError}
    </p>{/if}
</ConfirmDialog>
