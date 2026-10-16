<script lang="ts">
  import {
    clearHub,
    designateHub,
    devicesKeys,
    fetchDevices,
    formatDate,
    revokeDevice,
    toPresentedError,
    type DeviceRow,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    Checkbox,
    ConfirmDialog,
    DropdownMenu,
    EmptyState,
    Field,
    Icon,
    IconButton,
    Input,
    Skeleton,
    StatusBadge,
    Switch,
    Table,
    toast,
  } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsBlock from '$lib/settings/SettingsBlock.svelte';
  import SectionError from '$lib/settings/SectionError.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import { publicEnv } from '$lib/env';
  import { IS_SPA } from '$lib/platform';
  import { readShared } from '$lib/device/profile.svelte';
  import { offlineOutbox } from '$lib/offline/outbox.svelte';
  import { hubLink } from '$lib/hub/hub.svelte';
  import { printKotsWithHub, setPrintKotsWithHub } from '$lib/hub/kot-policy';
  import PairDeviceDialog from '$lib/settings/devices/PairDeviceDialog.svelte';
  import EditDeviceDialog from '$lib/settings/devices/EditDeviceDialog.svelte';
  import {
    canBeHub,
    deviceIcon,
    deviceSummary,
    hubStatusText,
    revokedText,
    seenText,
    signedInText,
  } from '$lib/settings/devices/present';

  /**
   * Settings › Devices (TAURI-03, tauri-offline-brief §5.1): the tills,
   * kitchen screens and waiter phones running the app for this business.
   * MANAGER+ only (the section is hidden otherwise and the API refuses).
   * Pair with a 10-minute code, rename or change what it opens as, and
   * remove: everyone on it is signed out and its live connection drops.
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const canManage = $derived(ws.access.sections.devices.write);

  const devices = createQuery(() => ({
    queryKey: devicesKeys.list(ws.businessId),
    queryFn: () => fetchDevices(ws.client, ws.businessId),
    staleTime: 0,
    // "Online" is a heartbeat within 5 minutes; keep the dots honest.
    refetchInterval: 30_000,
  }));

  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(t);
  });

  const list = $derived(devices.data);
  const active = $derived((list?.devices ?? []).filter((d) => !d.revokedAt));
  const removed = $derived((list?.devices ?? []).filter((d) => !!d.revokedAt));
  const atCap = $derived(!!list && list.activeCount >= list.limit);
  const date = (iso: string) => formatDate(iso, { timeZone: ws.timezone });
  const refresh = () =>
    ws.queryClient.invalidateQueries({ queryKey: devicesKeys.list(ws.businessId) });

  let pairOpen = $state(false);
  let editing = $state<DeviceRow | null>(null);

  let removing = $state<DeviceRow | null>(null);
  let removeOpen = $state(false);
  let wipe = $state(false);
  let busy = $state(false);
  let removeError = $state<string | null>(null);

  // OFF-04 (offline-write-brief §13.3): removing the till you're on while it
  // still holds unsent sales loses them (the server no longer accepts its
  // signature). Say how many, and make it an explicit choice.
  const thisDeviceId = IS_SPA ? (readShared()?.deviceId ?? null) : null;
  let loseUnsent = $state(false);
  const unsentHere = $derived(
    removing && removing.id === thisDeviceId ? offlineOutbox.unsent() : 0,
  );

  function askRemove(d: DeviceRow) {
    removing = d;
    loseUnsent = false;
    wipe = false;
    removeError = null;
    removeOpen = true;
  }

  // ── LAN hub (LAN-01, offline-write-brief §10) ───────────────────────────
  const hub = $derived(active.find((d) => d.isHub) ?? null);
  let hubTarget = $state<DeviceRow | null>(null);
  let hubOpen = $state(false);
  let hubClearing = $state(false);
  let hubBusy = $state(false);
  let hubError = $state<string | null>(null);

  function askHub(d: DeviceRow, clearing: boolean) {
    hubTarget = d;
    hubClearing = clearing;
    hubError = null;
    hubOpen = true;
  }

  async function saveHub() {
    if (!hubTarget) return;
    hubBusy = true;
    hubError = null;
    try {
      if (hubClearing) await clearHub(ws.client, ws.businessId, hubTarget.id);
      else await designateHub(ws.client, ws.businessId, hubTarget.id);
      hubOpen = false;
      toast.success(
        hubClearing ? `${hubTarget.name} is no longer the hub` : `${hubTarget.name} is now the hub`,
      );
      await refresh();
      // The tills and the hub PC itself pick the change up (this PC too).
      void hubLink.refresh();
    } catch (error) {
      hubError = toPresentedError(error).message;
    } finally {
      hubBusy = false;
    }
  }

  // This till's own link to the hub (the Windows and Android apps).
  const link = $derived(hubLink.client);
  const serving = $derived(hubLink.serving);
  let typedAddress = $state('');
  // Show the address this till already uses when a person typed it.
  $effect(() => {
    if (link?.source === 'typed' && link.address && !typedAddress) typedAddress = link.address;
  });
  let addressError = $state<string | null>(null);
  let addressSaving = $state(false);
  // LAN-02 (§10.7): KOTs at this till while offline with a healthy hub (default on).
  let kotsWithHub = $state(printKotsWithHub());
  function changeKotsWithHub(on: boolean) {
    kotsWithHub = on;
    setPrintKotsWithHub(on);
  }

  async function saveAddress() {
    addressSaving = true;
    addressError = null;
    try {
      await hubLink.setAddress(typedAddress.trim() || null);
      toast.success(typedAddress.trim() ? 'Hub address saved' : 'Hub address cleared');
    } catch (error) {
      const e = error as { message?: string };
      addressError = e?.message || 'That address can’t be used.';
    } finally {
      addressSaving = false;
    }
  }

  const linkText = $derived.by(() => {
    if (!link || link.state === 'none') return null;
    if (link.state === 'self') {
      if (serving?.running) {
        const where = serving.addresses.length ? ` at ${serving.addresses.join(', ')}` : '';
        const n = serving.clients;
        // LAN-02: who is in charge while the internet is down, and the drain.
        const authority =
          serving.authority === 'hub'
            ? ` The internet is down, so every till sends orders through this PC${serving.queued ? `. ${serving.queued} ${serving.queued === 1 ? 'change' : 'changes'} will send when the internet is back` : ''}.`
            : serving.authority === 'draining'
              ? ` The internet is back. Sending what was kept during the outage (${serving.queued} left).`
              : '';
        return `This PC is the hub${where}. ${n === 0 ? 'No devices' : n === 1 ? '1 device' : `${n} devices`} connected.${authority}`;
      }
      return hubLink.serveError === 'HUB_UNSUPPORTED'
        ? 'This device can’t be the hub. Make a wired Windows PC the hub instead.'
        : hubLink.serveError === 'HUB_PORT_BUSY'
          ? 'This PC is the hub, but port 47800 is in use, so it can’t start.'
          : hubLink.serveError === 'HUB_NO_NETWORK'
            ? 'This PC is the hub, but it isn’t on the shop’s network.'
            : 'This PC is the hub. Starting…';
    }
    if (link.state === 'connected') {
      const how =
        link.source === 'mdns'
          ? 'found on the network'
          : link.source === 'typed'
            ? 'at the address you typed'
            : 'at its last address';
      const authority =
        hubLink.authority === 'hub'
          ? ' The internet is down, so orders go through the hub.'
          : hubLink.authority === 'draining'
            ? ' The internet is back. The hub is sending what it kept.'
            : '';
      return link.source === 'local'
        ? `This PC runs the hub and its screens use it.${authority}`
        : `This device is connected to the hub (${link.address}, ${how}).${authority}`;
    }
    return 'This device is looking for the hub on the shop’s network.';
  });

  async function remove() {
    if (!removing) return;
    busy = true;
    removeError = null;
    try {
      await revokeDevice(ws.client, ws.businessId, removing.id, wipe);
      removeOpen = false;
      toast.success(`Removed ${removing.name}`);
      await refresh();
    } catch (error) {
      removeError = toPresentedError(error).message;
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head><title>Devices · Settings · {env.PUBLIC_APP_NAME}</title></svelte:head>

<PageHeader
  title="Devices"
  lead="Tills, kitchen screens and waiter phones running the app for {ws.name}. Pair a device once; after that, your team signs in on it with their own accounts."
>
  {#snippet actions()}
    {#if canManage && list}
      <Button onclick={() => (pairOpen = true)} disabled={atCap} data-testid="pair-device">
        <Icon name="plus" size={16} />Pair a device
      </Button>
    {/if}
  {/snippet}
</PageHeader>

{#if atCap}
  <div class="pb-6">
    <Alert tone="info" title="Device limit reached">
      {ws.name} has {list?.activeCount} of {list?.limit} devices. Remove one to pair another.
    </Alert>
  </div>
{/if}

{#if devices.isError}
  <SectionError
    what="devices"
    message={toPresentedError(devices.error).message}
    onRetry={() => devices.refetch()}
    retrying={devices.isFetching}
  />
{:else if !list}
  <SettingsBlock id="paired-devices" title="Paired devices" stacked>
    <div class="flex flex-col divide-y border-y" aria-busy="true">
      <span class="sr-only">Loading devices…</span>
      {#each [0, 1, 2] as i (i)}
        <div class="flex items-center gap-4 py-4" aria-hidden="true">
          <Skeleton class="size-10 rounded-lg" />
          <div class="flex flex-1 flex-col gap-2">
            <Skeleton class="h-4 w-36" /><Skeleton class="h-3.5 w-52 max-w-full" />
          </div>
          <Skeleton class="hidden h-6 w-20 rounded-full md:block" />
          <Skeleton class="hidden h-4 w-28 md:block" />
          <Skeleton class="size-9 rounded-lg" />
        </div>
      {/each}
    </div>
  </SettingsBlock>
{:else}
  <SettingsBlock
    id="paired-devices"
    title="Paired devices"
    stacked
    description={active.length
      ? `${list.activeCount} of ${list.limit}. Online means it checked in within the last 5 minutes.`
      : undefined}
  >
    {#if active.length === 0}
      <EmptyState
        level={3}
        align="start"
        icon="device-tablet"
        title="No devices yet"
        description="Pair the billing counter, a kitchen screen or a waiter’s phone. You’ll get a code to enter in the app on that device."
        class="py-6"
      >
        {#snippet actions()}
          {#if canManage}
            <Button onclick={() => (pairOpen = true)}>Pair a device</Button>
          {/if}
        {/snippet}
      </EmptyState>
    {:else}
      <div class="hidden md:block" data-testid="device-table">
        <Table.Root label="Paired devices">
          <Table.Header>
            <Table.Row>
              <Table.Head>Device</Table.Head>
              <Table.Head>Status</Table.Head>
              <Table.Head>Signed in</Table.Head>
              <Table.Head>Paired</Table.Head>
              <Table.Head class="w-12"><span class="sr-only">Actions</span></Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each active as d (d.id)}
              {@const seen = seenText(d, now)}
              <Table.Row>
                <Table.Cell class="py-3">
                  <div class="flex min-w-0 items-center gap-3">
                    <span
                      class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
                    >
                      <Icon name={deviceIcon(d)} size={20} />
                    </span>
                    <div class="flex min-w-0 flex-col gap-0.5">
                      <span class="flex min-w-0 items-center gap-2">
                        <span class="truncate font-medium text-foreground">{d.name}</span>
                        {#if d.isHub}<Badge tone="info">Hub</Badge>{/if}
                      </span>
                      <span class="truncate text-xs text-muted-foreground">{deviceSummary(d)}</span>
                    </div>
                  </div>
                </Table.Cell>
                <Table.Cell class="py-3">
                  <StatusBadge tone={seen.tone} label={seen.text} />
                </Table.Cell>
                <Table.Cell class="py-3 text-sm text-foreground">
                  <span class={d.signedIn ? '' : 'text-muted-foreground'}>{signedInText(d)}</span>
                </Table.Cell>
                <Table.Cell class="py-3 text-sm text-muted-foreground">
                  <span class="flex flex-col gap-0.5">
                    <span>{date(d.createdAt)}</span>
                    {#if d.registeredBy?.name}<span class="text-xs">by {d.registeredBy.name}</span
                      >{/if}
                  </span>
                </Table.Cell>
                <Table.Cell class="py-2">
                  {#if canManage}{@render rowMenu(d)}{/if}
                </Table.Cell>
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      </div>

      <ul class="flex flex-col divide-y border-y md:hidden" data-testid="device-list">
        {#each active as d (d.id)}
          {@const seen = seenText(d, now)}
          <li class="flex items-start gap-3 py-4">
            <span
              class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
            >
              <Icon name={deviceIcon(d)} size={20} />
            </span>
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <span class="flex min-w-0 items-center gap-2">
                <span class="truncate text-sm font-medium text-foreground">{d.name}</span>
                {#if d.isHub}<Badge tone="info">Hub</Badge>{/if}
              </span>
              <span class="truncate text-xs text-muted-foreground">{deviceSummary(d)}</span>
              <div class="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1">
                <StatusBadge tone={seen.tone} label={seen.text} />
                <span class="text-xs text-muted-foreground">{signedInText(d)}</span>
              </div>
            </div>
            {#if canManage}{@render rowMenu(d)}{/if}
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
        How pairing works
      </summary>
      <ol
        class="ml-6 flex list-decimal flex-col gap-1.5 pb-2 text-muted-foreground marker:text-muted-foreground"
      >
        <li>Install the app on the device and open it.</li>
        <li>
          Here, choose <span class="text-foreground">Pair a device</span> and pick what it’s for.
        </li>
        <li>
          Enter the 8-character code on the device, or scan it. Codes work once, for 10 minutes.
        </li>
        <li>
          Staff then sign in on it with their own accounts. A paired device only reaches {ws.name}.
        </li>
      </ol>
      <p class="ml-6 pb-2 text-muted-foreground">
        Removing a device signs everyone out of it and stops it receiving orders straight away.
        Personal phones that people sign in on are managed from their own account.
      </p>
    </details>
  </SettingsBlock>

  <SettingsBlock
    id="lan-hub"
    title="Kitchen hub"
    description="A Windows PC in the shop that stays on, wired to the router. Tills and kitchen screens in the app send and receive orders through it over the shop’s network. Browsers don’t use it."
  >
    <div class="flex flex-col divide-y border-y" data-testid="hub-section">
      <div class="flex flex-col gap-1 py-4">
        {#if hub}
          {@const status = hubStatusText(hub, now)}
          <span class="flex flex-wrap items-center gap-2">
            <span class="text-sm font-medium text-foreground">{hub.name}</span>
            <StatusBadge tone={status.tone} label={status.text} />
          </span>
          <span class="text-xs text-muted-foreground">
            {canManage ? 'Change it from a device’s actions menu.' : 'A manager can change it.'}
          </span>
        {:else}
          <span class="text-sm text-foreground">No hub</span>
          <span class="text-xs text-muted-foreground">
            {canManage
              ? 'Make a wired Windows till or kitchen PC the hub from its actions menu. Without one, every device talks to the cloud directly, as now.'
              : 'Every device talks to the cloud directly.'}
          </span>
        {/if}
      </div>
      {#if linkText}
        <div class="flex flex-col gap-3 py-4" data-testid="hub-link">
          <p class="text-sm text-foreground">{linkText}</p>
          {#if link && link.state !== 'none'}
            <Field.Root
              orientation="horizontal"
              class="flex-nowrap items-start justify-between gap-6"
              data-testid="hub-kot-at-till"
            >
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <Field.Label>Also print kitchen tickets here when offline</Field.Label>
                <Field.Description
                  >When the internet is down, the kitchen screens still get every order through the
                  hub. Turn this on to also print a paper ticket on this device’s printer. If the
                  hub can’t be reached, tickets always print at the till.</Field.Description
                >
              </div>
              <Switch
                bind:checked={() => kotsWithHub, (v) => changeKotsWithHub(v)}
                class="mt-0.5"
              />
            </Field.Root>
          {/if}
          {#if link && link.state !== 'self' && link.source !== 'local'}
            <Field.Root>
              <Field.Label>Hub address</Field.Label>
              <Field.Description>
                Only if this device can’t find the hub by itself: the hub PC’s local address, like
                192.168.1.20.
              </Field.Description>
              <form
                class="flex max-w-md gap-2"
                onsubmit={(e) => {
                  e.preventDefault();
                  void saveAddress();
                }}
              >
                <Input
                  bind:value={typedAddress}
                  placeholder="192.168.1.20"
                  inputmode="url"
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck={false}
                />
                <Button type="submit" variant="outline" loading={addressSaving}>Save</Button>
              </form>
              <Field.Error message={addressError} />
            </Field.Root>
          {/if}
        </div>
      {/if}
    </div>
  </SettingsBlock>

  {#if removed.length}
    <SettingsBlock
      id="removed-devices"
      title="Removed"
      stacked
      description="Devices removed in the last 30 days. Pair one again with a new code to use it."
    >
      <ul class="flex flex-col divide-y border-y" data-testid="removed-device-list">
        {#each removed as d (d.id)}
          <li class="flex items-center gap-3 py-3.5">
            <span
              class="flex size-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground"
            >
              <Icon name={deviceIcon(d)} size={20} />
            </span>
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="truncate text-sm font-medium text-muted-foreground">{d.name}</span>
              <span class="text-xs text-muted-foreground">{revokedText(d, now)}</span>
            </div>
          </li>
        {/each}
      </ul>
    </SettingsBlock>
  {/if}
{/if}

{#snippet rowMenu(d: DeviceRow)}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <IconButton {...props} icon="more" size="sm" variant="ghost" label="Actions for {d.name}" />
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end">
      <DropdownMenu.Item onSelect={() => (editing = d)}
        ><Icon name="edit" size={16} />Edit</DropdownMenu.Item
      >
      {#if d.isHub}
        <DropdownMenu.Item onSelect={() => askHub(d, true)}
          ><Icon name="close" size={16} />Stop using as the hub</DropdownMenu.Item
        >
      {:else if canBeHub(d)}
        <DropdownMenu.Item onSelect={() => askHub(d, false)}
          ><Icon name="printer-network" size={16} />Make this the hub</DropdownMenu.Item
        >
      {/if}
      <DropdownMenu.Separator />
      <DropdownMenu.Item onSelect={() => askRemove(d)} class="text-destructive"
        ><Icon name="trash" size={16} />Remove</DropdownMenu.Item
      >
    </DropdownMenu.Content>
  </DropdownMenu.Root>
{/snippet}

<PairDeviceDialog bind:open={pairOpen} {ws} onPaired={() => void refresh()} />

<EditDeviceDialog
  bind:target={editing}
  {ws}
  onSaved={(d) => {
    toast.success(`Saved ${d.name}`);
    void refresh();
  }}
/>

<ConfirmDialog
  bind:open={hubOpen}
  title={hubTarget
    ? hubClearing
      ? `Stop using ${hubTarget.name} as the hub?`
      : `Make ${hubTarget.name} the hub?`
    : 'Kitchen hub'}
  description={hubClearing
    ? 'Tills and kitchen screens go back to talking to the cloud directly.'
    : 'Use a PC that stays on and is plugged into the router with a cable. Tills and kitchen screens on the shop’s network connect to it.'}
  confirmLabel={hubClearing ? 'Stop using as the hub' : 'Make this the hub'}
  busy={hubBusy}
  onConfirm={saveHub}
>
  {#if !hubClearing && hub && hubTarget && hub.id !== hubTarget.id}
    <p class="text-sm text-muted-foreground">{hub.name} stops being the hub.</p>
  {/if}
  {#if hubError}<Alert tone="destructive">{hubError}</Alert>{/if}
</ConfirmDialog>

<ConfirmDialog
  bind:open={removeOpen}
  title={removing ? `Remove ${removing.name}?` : 'Remove device?'}
  description="Everyone signed in on it is signed out and it stops receiving orders right away. To use it again, pair it with a new code."
  confirmLabel="Remove device"
  tone="destructive"
  {busy}
  confirmDisabled={unsentHere > 0 && !loseUnsent}
  onConfirm={remove}
>
  {#if unsentHere > 0}
    <Alert tone="warning" role="none" title="This till has sales it hasn't sent">
      {unsentHere}
      {unsentHere === 1 ? 'action is' : 'actions are'} still waiting to reach the server. Connect and
      let them send first: once the till is removed, they can't.
    </Alert>
    <Field.Root orientation="horizontal" class="items-start">
      <Checkbox bind:checked={loseUnsent} class="mt-0.5" />
      <div class="flex flex-col gap-0.5">
        <Field.Label>Remove it anyway and lose them</Field.Label>
        <Field.Description>Recorded with your name.</Field.Description>
      </div>
    </Field.Root>
  {:else}
    <p class="text-sm text-muted-foreground">
      If it was used offline, connect it first so its sales send.
    </p>
  {/if}
  <Field.Root orientation="horizontal" class="items-start">
    <Checkbox bind:checked={wipe} class="mt-0.5" />
    <div class="flex flex-col gap-0.5">
      <Field.Label>Also erase its saved data</Field.Label>
      <Field.Description>
        For a lost or sold device. It deletes the menu and orders kept on the device, after sending
        anything not yet synced.
      </Field.Description>
    </div>
  </Field.Root>
  {#if removeError}<Alert tone="destructive">{removeError}</Alert>{/if}
</ConfirmDialog>
