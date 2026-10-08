<script lang="ts">
  import {
    fetchApiKeys,
    formatDate,
    revokeApiKey,
    rotateApiKey,
    settingsKeys,
    toPresentedError,
    type ApiKeyRow,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Badge, Button, ConfirmDialog, CopyButton, Dialog, Skeleton, toast } from '@ocopus/ui';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import { scopeLabel } from '$lib/settings/api-keys/labels';
  import { publicEnv } from '$lib/env';
  import CreateKeyDialog from '$lib/settings/api-keys/CreateKeyDialog.svelte';
  import KeyReveal from '$lib/settings/api-keys/KeyReveal.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';

  /**
   * Settings › API keys (PRD 16 §5.14, settings-brief §4.12). Owners see and
   * revoke every key; managers only their own. Without the Enterprise plan
   * the list and Revoke stay and Create is replaced by the upgrade note.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const access = $derived(ws.access);
  const owner = $derived(access.isOwner);
  const me = $derived((page.data as { user?: { id: string } }).user?.id ?? '');
  const MAX = 5;

  const keys = createQuery(() => ({
    queryKey: settingsKeys.apiKeys(ws.businessId),
    queryFn: () => fetchApiKeys(ws.client, ws.businessId),
    staleTime: 0,
  }));

  const active = $derived((keys.data ?? []).filter((k) => k.isActive));
  const revoked = $derived((keys.data ?? []).filter((k) => !k.isActive));
  const date = (v: string | null) => (v ? formatDate(v, { timeZone: ws.timezone }) : null);
  const mine = (k: ApiKeyRow) => k.userId === me;

  let createOpen = $state(false);
  const refresh = () => ws.queryClient.invalidateQueries({ queryKey: settingsKeys.apiKeys(ws.businessId) });

  let revoking = $state<ApiKeyRow | null>(null);
  let revokeOpen = $state(false);
  let busy = $state(false);
  let actionError = $state<string | null>(null);
  async function revoke() {
    if (!revoking) return;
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
  let rotatedKey = $state('');
  async function rotate() {
    if (!rotating) return;
    busy = true;
    actionError = null;
    try {
      rotatedKey = (await rotateApiKey(ws.client, ws.businessId, rotating.id)).key;
      rotateOpen = false;
      await refresh();
    } catch (error) {
      actionError = toPresentedError(error).message;
    } finally {
      busy = false;
    }
  }

  const mcpUrl = $derived(
    `${(env.PUBLIC_API_BASE || (typeof location !== 'undefined' ? location.origin : '')).replace(/\/+$/, '')}/mcp`,
  );
</script>

<svelte:head><title>API keys · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader
  title="API keys"
  lead="Keys let integrations and AI assistants work with {ws.name}. Each key can do only what you give it."
>
  {#snippet actions()}
    {#if access.apiKeysCreate && keys.data}
      <Button onclick={() => (createOpen = true)} disabled={active.length >= MAX} data-testid="create-key"
        >New key</Button
      >
    {/if}
  {/snippet}
</PageHeader>

{#if keys.isError}
  <SectionError
    what="API keys"
    message={toPresentedError(keys.error).message}
    onRetry={() => keys.refetch()}
    retrying={keys.isFetching}
  />
{:else if !keys.data}
  <SettingsBlock id="active-keys" title="Active keys">
    <div class="flex flex-col divide-y border-y" aria-busy="true">
      <span class="sr-only">Loading API keys…</span>
      {#each [0, 1, 2] as i (i)}
        <div class="flex items-center gap-6 py-4" aria-hidden="true">
          <div class="flex flex-1 flex-col gap-2"><Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-64 max-w-full" /></div>
          <Skeleton class="h-9 w-20 rounded-lg" />
        </div>
      {/each}
    </div>
  </SettingsBlock>
{:else}
  <SettingsBlock
    id="active-keys"
    title="Active keys"
    description={owner ? `${active.length} of ${MAX} in use.` : `${active.length} of ${MAX} in use (yours).`}
  >
    {#if active.length === 0}
      <p class="text-sm text-muted-foreground" data-testid="no-keys">
        {access.apiKeysCreate
          ? 'No keys yet. Create one when you connect an integration or an assistant.'
          : owner
            ? 'No keys yet.'
            : 'No keys yet. Your owner sees every key in the business.'}
      </p>
    {:else}
      {@render rows(active, true)}
    {/if}
    {#if !access.apiKeysPlan && access.sections['api-keys'].write}
      <div class="flex flex-wrap items-center justify-between gap-3" data-testid="api-plan-note">
        <p class="text-sm text-muted-foreground">
          Creating keys needs the Enterprise plan. Existing keys stay listed and can be revoked.
        </p>
        {#if owner}<Button variant="outline" size="sm" href="/dashboard/billing">See plans</Button>{/if}
      </div>
    {/if}
  </SettingsBlock>

  {#if revoked.length}
    <SettingsBlock id="revoked-keys" title="Revoked" description="These no longer work.">
      {@render rows(revoked, false)}
    </SettingsBlock>
  {/if}

  <SettingsBlock
    id="mcp"
    title="Connect an assistant"
    description="Point an MCP client at this address and give it one of your keys."
  >
    <div class="flex flex-wrap items-center gap-3">
      <code class="rounded-md bg-muted px-2.5 py-1.5 font-mono text-sm text-foreground break-all">{mcpUrl}</code>
      <CopyButton value={mcpUrl} label="Copy" variant="outline" size="sm" />
    </div>
    <p class="text-sm text-muted-foreground">
      A key can't use features that are turned off. During a plan grace period it can only read.
    </p>
  </SettingsBlock>
{/if}

{#snippet rows(list: ApiKeyRow[], live: boolean)}
  <ul class="flex flex-col divide-y border-y" data-testid={live ? 'active-key-list' : 'revoked-key-list'}>
    {#each list as k (k.id)}
      <li class="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between">
        <div class="flex min-w-0 flex-col gap-1.5">
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-sm font-medium text-foreground">{k.name}</span>
            <span class="font-mono text-xs text-muted-foreground">{k.keyPrefix}…</span>
          </div>
          <div class="flex flex-wrap gap-1">
            {#each k.scopes.slice(0, 3) as s (s)}<Badge tone="neutral">{scopeLabel(s)}</Badge>{/each}
            {#if k.scopes.length > 3}<Badge tone="outline">+{k.scopes.length - 3}</Badge>{/if}
          </div>
          <p class="text-xs leading-5 text-muted-foreground">
            {#if owner && (k.userName || k.userEmail)}By {k.userName || k.userEmail} · {/if}
            {k.lastUsedAt ? `Last used ${date(k.lastUsedAt)}` : 'Never used'}
            · {k.expiresAt ? `Expires ${date(k.expiresAt)}` : 'No expiry'}
          </p>
        </div>
        {#if live && (owner || mine(k))}
          <div class="flex shrink-0 gap-2">
            {#if mine(k) && access.apiKeysCreate}
              <Button
                variant="outline"
                size="sm"
                onclick={() => {
                  actionError = null;
                  rotating = k;
                  rotateOpen = true;
                }}>Rotate</Button
              >
            {/if}
            <Button
              variant="destructive-ghost"
              size="sm"
              onclick={() => {
                actionError = null;
                revoking = k;
                revokeOpen = true;
              }}>Revoke</Button
            >
          </div>
        {/if}
      </li>
    {/each}
  </ul>
{/snippet}

<CreateKeyDialog bind:open={createOpen} {ws} onCreated={refresh} />

<ConfirmDialog
  bind:open={revokeOpen}
  title={revoking ? `Revoke ${revoking.name}?` : 'Revoke key?'}
  description="Anything using this key stops working straight away. This can't be undone."
  confirmLabel="Revoke key"
  tone="destructive"
  {busy}
  onConfirm={revoke}
>
  {#if actionError}<p class="text-sm font-medium text-destructive" role="alert">{actionError}</p>{/if}
</ConfirmDialog>

<ConfirmDialog
  bind:open={rotateOpen}
  title={rotating ? `Rotate ${rotating.name}?` : 'Rotate key?'}
  description="You get a new key with the same access; the old one stops working now."
  confirmLabel="Rotate key"
  {busy}
  onConfirm={rotate}
>
  {#if actionError}<p class="text-sm font-medium text-destructive" role="alert">{actionError}</p>{/if}
</ConfirmDialog>

<Dialog.Root
  open={!!rotatedKey}
  onOpenChange={(next) => {
    if (!next) rotatedKey = '';
  }}
>
  <Dialog.Content class="max-w-lg">
    <Dialog.Header>
      <Dialog.Title>Key rotated</Dialog.Title>
      <Dialog.Description>Replace the old key in your integration now.</Dialog.Description>
    </Dialog.Header>
    {#if rotatedKey}<KeyReveal value={rotatedKey} />{/if}
    <Dialog.Footer><Button onclick={() => (rotatedKey = '')}>Done</Button></Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
