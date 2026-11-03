<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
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
    ErrorState,
    Field,
    Icon,
    IconButton,
    Input,
    ListSkeleton,
    PageEmpty,
    PageHeader,
    Section,
    Table,
    toast,
    type ActivityEntry,
  } from '@ocopus/ui';
  import { page } from '$app/state';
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
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';

  /**
   * Settings › API keys (ai11–ai15, ai-assistant-api-keys brief §5.12–5.16).
   * Owners see and revoke every key; managers their own. The cap, labels and
   * refusals come from the server (BE-KEY-03/10). A raw key exists only in
   * `reveal` below, from the create or rotate response until the reveal
   * dialog closes; it never reaches a store, the URL or storage.
   *
   * UI-4f: the keys, removed keys and activity are `Section`s; "New key" is
   * in the header once a key exists and in the first-run state before that
   * (never both). "Connect an AI tool" says what it is in plain words; the
   * MCP address and config snippet sit behind a disclosure. The address is
   * `PUBLIC_API_BASE`, else this page's origin (the deploy's own domain);
   * a dev build shows its dev origin because that is where its API is.
   * No key count chart: "N of M keys in use" is one figure, said in words.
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
      toast.success(m.settings_keys_revoked_toast({ name: revoking.name }));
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
          ? m.settings_keys_still_works({ message: r.message })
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

<svelte:head
  ><title
    >{m.settings_head({ section: m.settings_rail_api_keys(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<div class="flex flex-col gap-10">
  <PageHeader
    title={m.settings_rail_api_keys()}
    description={m.settings_u4o_keys_lead({ name: ws.name })}
  >
    {#snippet actions()}
      {#if access.apiKeysCreate && list && !planOff && active.length > 0}
        <Button
          onclick={() => (createOpen = true)}
          disabled={createBlocked !== null}
          data-testid="create-key"
        >
          <Icon name="plus" size={16} />{m.settings_keys_new()}
        </Button>
      {/if}
    {/snippet}
  </PageHeader>

  <div class="flex flex-col gap-3 empty:hidden" data-testid="key-notices">
    {#if planOff}
      <Alert tone="info" title={m.settings_keys_plan_title()}>
        {owner ? m.settings_keys_plan_owner() : m.settings_keys_plan_other()}
        {#snippet actions()}
          {#if owner}<Button variant="outline" size="sm" href="{ws.base}/billing"
              >{m.settings_see_plans()}</Button
            >{/if}
        {/snippet}
      </Alert>
    {:else if access.graceReadOnly}
      <Alert tone="warning" role="none" title={m.settings_keys_grace_title()}>
        {m.settings_keys_grace_body()}
      </Alert>
    {:else if atCap && access.apiKeysCreate}
      <Alert tone="info" title={m.settings_keys_limit_title()}>
        {m.settings_keys_cap_body({ active: list?.activeCount ?? 0, limit })}
      </Alert>
    {/if}
    {#if !online}
      <Alert tone="warning">{m.settings_keys_offline_all()}</Alert>
    {/if}
    {#if noExpiry.length > 0}
      <Alert
        tone="warning"
        role="none"
        title={m.settings_keys_no_expiry_title({ count: noExpiry.length })}
      >
        {noExpiry.length === 1
          ? m.settings_keys_no_expiry_body_one({ name: noExpiry[0]?.name ?? '' })
          : m.settings_keys_no_expiry_body_many()}
        {#snippet actions()}
          {#if noExpiry.length === 1 && noExpiry[0]}
            {@const k = noExpiry[0]}
            <Button variant="outline" size="sm" onclick={() => (expiryTarget = k)}
              >{m.settings_keys_set_expiry()}</Button
            >
          {/if}
        {/snippet}
      </Alert>
    {/if}
  </div>

  {#if keys.isError && !list}
    <ErrorState
      level={3}
      title={m.settings_section_error_title({ what: m.settings_rail_api_keys() })}
      message={m.settings_section_error_body({ message: toPresentedError(keys.error).message })}
      onRetry={() => keys.refetch()}
      retrying={keys.isFetching}
      class="items-start text-left"
    />
  {:else if !list}
    <Section id="active-keys" title={m.settings_keys_active()} loading>
      <ListSkeleton rows={3} plain />
    </Section>
  {:else}
    <Section
      id="active-keys"
      title={m.settings_keys_active()}
      description={planOff
        ? m.settings_keys_desc_plan_off()
        : owner
          ? m.settings_keys_desc_owner({ active: list.activeCount, limit })
          : m.settings_keys_desc_mine({ count: active.filter(mine).length })}
    >
      {#if active.length === 0 && inactive.length > 0}
        <p class="border-y py-4 text-sm text-muted-foreground" data-testid="no-working-keys">
          {planOff ? m.settings_keys_none_working_plan() : m.settings_keys_none_working()}
        </p>
      {:else if active.length === 0}
        <PageEmpty
          kind="first-run"
          icon="key"
          title={m.settings_keys_empty_title()}
          description={access.apiKeysCreate && !planOff
            ? m.settings_keys_empty_create()
            : m.settings_keys_empty_other()}
          action={access.apiKeysCreate && !planOff && createBlocked === null
            ? { label: m.settings_keys_new(), icon: 'plus', onclick: () => (createOpen = true) }
            : null}
        />
      {:else}
        <div class="hidden md:block" data-testid="active-key-table">
          <Table.Root label={m.settings_keys_table_label()}>
            <Table.Header>
              <Table.Row>
                <Table.Head>{m.settings_keys_key()}</Table.Head>
                {#if owner}<Table.Head>{m.settings_keys_created_by_head()}</Table.Head>{/if}
                <Table.Head>{m.settings_keys_last_used()}</Table.Head>
                <Table.Head>{m.settings_keys_expires()}</Table.Head>
                <Table.Head class="w-12"
                  ><span class="sr-only">{m.settings_keys_actions()}</span></Table.Head
                >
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
                      <span class="text-xs text-muted-foreground"
                        >{accessSummary(k, scopeLabel)}</span
                      >
                      {#if k.destructive}
                        <span class="text-xs font-medium text-warning-soft-foreground"
                          >{m.settings_keys_includes_destructive()}</span
                        >
                      {/if}
                    </div>
                  </Table.Cell>
                  {#if owner}
                    <Table.Cell class="py-3 align-top text-sm text-foreground">
                      {k.userName || k.userEmail || m.settings_keys_former_member()}
                    </Table.Cell>
                  {/if}
                  <Table.Cell class="py-3 align-top text-sm text-muted-foreground">
                    <span
                      title={k.lastUsedIp
                        ? m.settings_keys_from_ip({ ip: k.lastUsedIp })
                        : undefined}>{lastUsedText(k.lastUsedAt)}</span
                    >
                  </Table.Cell>
                  <Table.Cell class="py-3 align-top text-sm">
                    {#if !k.expiresAt && (owner || mine(k))}
                      <Button
                        variant="link"
                        size="sm"
                        class="-mx-3 -my-2 text-warning-soft-foreground"
                        onclick={() => (expiryTarget = k)}>{m.settings_keys_no_expiry_set()}</Button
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
                    >{m.settings_keys_includes_destructive()}</span
                  >
                {/if}
                <p class="text-xs leading-5 text-muted-foreground">
                  {#if owner}{m.settings_keys_by({
                      name: k.userName || k.userEmail || m.settings_keys_former_member_lc(),
                    })} ·
                  {/if}{m.settings_keys_used({ when: lastUsedText(k.lastUsedAt).toLowerCase() })}
                  ·
                  {#if !k.expiresAt}
                    <span class="font-medium text-warning-soft-foreground"
                      >{m.settings_keys_no_expiry()}</span
                    >
                  {:else}
                    <span
                      class={exp.tone === 'warning'
                        ? 'font-medium text-warning-soft-foreground'
                        : exp.tone === 'destructive'
                          ? 'font-medium text-destructive'
                          : ''}>{m.settings_keys_expires_text({ text: exp.text })}</span
                    >
                  {/if}
                </p>
              </div>
              {#if hasActions(k)}{@render rowMenu(k)}{/if}
            </li>
          {/each}
        </ul>
      {/if}

      <details class="group mt-3 text-sm">
        <summary
          class="flex min-h-11 cursor-pointer list-none items-center gap-2 font-medium text-foreground [&::-webkit-details-marker]:hidden"
        >
          <Icon
            name="chevron-right"
            size={16}
            class="transition-transform group-open:rotate-90 motion-reduce:transition-none"
          />
          {m.settings_keys_stop_q()}
        </summary>
        <ul
          class="ml-6 flex list-disc flex-col gap-1.5 pb-2 text-muted-foreground marker:text-border"
        >
          <li>{m.settings_keys_stop_1()}</li>
          <li>{m.settings_keys_stop_2()}</li>
          <li>{m.settings_keys_stop_3()}</li>
          <li>{m.settings_keys_stop_4()}</li>
          <li>{m.settings_keys_stop_5()}</li>
        </ul>
      </details>
    </Section>

    {#if inactive.length}
      <Section
        id="inactive-keys"
        title={m.settings_keys_inactive()}
        count={inactive.length}
        description={m.settings_keys_inactive_desc()}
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
                  <p class="text-xs text-muted-foreground">
                    {m.settings_keys_created_by({ name: k.userName || k.userEmail || '' })}
                  </p>
                {/if}
              </div>
              {#if canRevokeInactive(k) && canRevoke(k)}
                <Button variant="destructive-ghost" size="sm" onclick={() => askRevoke(k)}
                  >{m.settings_keys_revoke()}</Button
                >
              {/if}
            </li>
          {/each}
        </ul>
      </Section>
    {/if}

    <Section
      id="mcp"
      title={m.settings_keys_connect_ai()}
      description={m.settings_u4o_keys_ai_desc()}
    >
      <details class="group text-sm" data-testid="mcp-setup">
        <summary
          class="flex min-h-11 cursor-pointer list-none items-center gap-2 font-medium text-foreground [&::-webkit-details-marker]:hidden"
        >
          <Icon
            name="chevron-right"
            size={16}
            class="transition-transform group-open:rotate-90 motion-reduce:transition-none"
          />
          {m.settings_u4o_keys_ai_setup()}
        </summary>
        <div class="flex max-w-2xl flex-col gap-4 pt-2 pb-2">
          <p class="text-muted-foreground">{m.settings_keys_mcp_desc()}</p>
          <Field.Root>
            <Field.Label>{m.settings_keys_mcp_address()}</Field.Label>
            <div class="flex min-w-0 items-center gap-2">
              <Input value={mcpUrl} readonly class="min-w-0 font-mono text-sm" />
              <CopyButton
                value={mcpUrl}
                label={m.common_copy()}
                aria-label={m.settings_keys_copy_mcp()}
              />
            </div>
          </Field.Root>
          <McpSnippet url={mcpUrl} {serverName} />
        </div>
      </details>
    </Section>

    <Section
      id="key-activity"
      title={m.settings_keys_activity()}
      description={m.settings_keys_activity_desc()}
      loading={!activity.data && !activity.isError}
      error={activity.isError && !activity.data
        ? {
            message: m.settings_keys_activity_error(),
            onRetry: () => activity.refetch(),
            retrying: activity.isFetching,
          }
        : null}
    >
      {#if !activity.data}
        <ListSkeleton rows={3} plain />
      {:else if activityEntries.length === 0}
        <p class="text-sm text-muted-foreground">{m.settings_keys_nothing_yet()}</p>
      {:else}
        <ActivityList entries={activityEntries} initial={6} label={m.settings_keys_activity()} />
      {/if}
    </Section>
  {/if}
</div>

{#snippet rowMenu(k: ApiKeyRow)}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <IconButton
          {...props}
          icon="more"
          variant="ghost"
          label={m.settings_keys_actions_for({ name: k.name })}
        />
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end">
      {#if canRotate(k)}
        <DropdownMenu.Item onSelect={() => askRotate(k)} disabled={!online}
          ><Icon name="refresh" size={16} />{m.settings_keys_rotate()}</DropdownMenu.Item
        >
      {/if}
      {#if canSetExpiry(k)}
        <DropdownMenu.Item onSelect={() => (expiryTarget = k)}
          ><Icon name="date" size={16} />{m.settings_keys_set_expiry()}</DropdownMenu.Item
        >
      {/if}
      {#if canRevoke(k)}
        {#if canRotate(k) || canSetExpiry(k)}<DropdownMenu.Separator />{/if}
        <DropdownMenu.Item onSelect={() => askRevoke(k)} class="text-destructive"
          ><Icon name="trash" size={16} />{m.settings_keys_revoke()}</DropdownMenu.Item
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
  title={revoking
    ? m.settings_keys_revoke_q({ name: revoking.name })
    : m.settings_keys_revoke_key_q()}
  description={revoking ? m.settings_keys_revoke_desc({ prefix: revoking.keyPrefix }) : ''}
  confirmLabel={m.settings_keys_revoke_key()}
  tone="destructive"
  {busy}
  confirmDisabled={!typedOk}
  onConfirm={revoke}
>
  {#if revoking?.destructive}
    <Field.Root>
      <Field.Label
        ><RichText text={m.settings_keys_type_to_confirm({ name: slot('name') })}
          >{#snippet part()}<span class="font-mono">{revoking!.name}</span>{/snippet}</RichText
        ></Field.Label
      >
      <Input bind:value={typed} autocomplete="off" />
      <Field.Description>{m.settings_keys_destructive_warn()}</Field.Description>
    </Field.Root>
  {/if}
  {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
</ConfirmDialog>

<ConfirmDialog
  bind:open={rotateOpen}
  title={rotating
    ? m.settings_keys_rotate_q({ name: rotating.name })
    : m.settings_keys_rotate_key_q()}
  description={m.settings_keys_rotate_desc()}
  confirmLabel={m.settings_keys_rotate_key()}
  {busy}
  confirmDisabled={!online}
  onConfirm={rotate}
>
  {#if actionError}<Alert tone="destructive">{actionError}</Alert>{/if}
</ConfirmDialog>
