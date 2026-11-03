<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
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
    ErrorState,
    Field,
    Icon,
    IconButton,
    Input,
    ListSkeleton,
    PageEmpty,
    PageHeader,
    Section,
    SettingRow,
    SettingsGroup,
    StatusBadge,
    Switch,
    Table,
    toast,
  } from '@ocopus/ui';
  import { ProgressRing } from '@ocopus/ui/charts';
  import { businessVertical } from '$lib/i18n/vertical';
  import { MANAGERS_PLUS } from '$lib/settings/access';
  import ReadOnlyNote from '$lib/settings/ReadOnlyNote.svelte';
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
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';

  /**
   * Settings › Devices (TAURI-03, tauri-offline-brief §5.1): the tills,
   * kitchen screens and waiter phones running the app for this business.
   * MANAGER+ only (the section is hidden otherwise and the API refuses).
   * Pair with a 10-minute code, rename or change what it opens as, and
   * remove: everyone on it is signed out and its live connection drops.
   *
   * UI-4f: the paired devices and the removed ones are `Section` lists, the
   * hub is a `SettingsGroup`. "Pair a device" is in the header once there is
   * a device, and in the first-run state before that (never both). A ring
   * says how many of the plan's devices are in use: the question behind the
   * device limit. Outside restaurants the words name tills, not kitchen
   * screens or waiter phones, and the kitchen-ticket switch is hidden.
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
  const vertical = $derived(businessVertical());
  const kitchen = $derived(vertical === 'restaurant');
  // A ring only means something against a real cap (not an unlimited plan).
  const showRing = $derived(!!list && list.limit > 0 && list.limit <= 100);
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
        hubClearing
          ? m.settings_dev_hub_cleared_toast({ name: hubTarget.name })
          : m.settings_dev_hub_set_toast({ name: hubTarget.name }),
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
      toast.success(
        typedAddress.trim() ? m.settings_dev_address_saved() : m.settings_dev_address_cleared(),
      );
    } catch (error) {
      const e = error as { message?: string };
      addressError = e?.message || m.settings_dev_address_bad();
    } finally {
      addressSaving = false;
    }
  }

  const linkText = $derived.by(() => {
    if (!link || link.state === 'none') return null;
    if (link.state === 'self') {
      if (serving?.running) {
        const n = serving.clients;
        const queued = serving.queued;
        return [
          serving.addresses.length
            ? m.settings_dev_link_self_at({ addresses: serving.addresses.join(', ') })
            : m.settings_dev_link_self(),
          n === 0 ? m.settings_dev_link_no_clients() : m.settings_dev_link_clients({ count: n }),
          // LAN-02: who is in charge while the internet is down, and the drain.
          serving.authority === 'hub'
            ? queued
              ? m.settings_dev_link_self_hub_queued({ count: queued })
              : m.settings_dev_link_self_hub()
            : serving.authority === 'draining'
              ? m.settings_dev_link_self_draining({ count: queued })
              : '',
        ]
          .filter(Boolean)
          .join(' ');
      }
      return hubLink.serveError === 'HUB_UNSUPPORTED'
        ? m.settings_dev_link_unsupported()
        : hubLink.serveError === 'HUB_PORT_BUSY'
          ? m.settings_dev_link_port_busy()
          : hubLink.serveError === 'HUB_NO_NETWORK'
            ? m.settings_dev_link_no_network()
            : m.settings_dev_link_starting();
    }
    if (link.state === 'connected') {
      const address = link.address ?? '';
      const where =
        link.source === 'local'
          ? m.settings_dev_link_local()
          : link.source === 'mdns'
            ? m.settings_dev_link_connected_mdns({ address })
            : link.source === 'typed'
              ? m.settings_dev_link_connected_typed({ address })
              : m.settings_dev_link_connected_last({ address });
      const authority =
        hubLink.authority === 'hub'
          ? m.settings_dev_link_via_hub()
          : hubLink.authority === 'draining'
            ? m.settings_dev_link_hub_draining()
            : '';
      return authority ? `${where} ${authority}` : where;
    }
    return m.settings_dev_link_looking();
  });

  async function remove() {
    if (!removing) return;
    busy = true;
    removeError = null;
    try {
      await revokeDevice(ws.client, ws.businessId, removing.id, wipe);
      removeOpen = false;
      toast.success(m.settings_dev_removed_toast({ name: removing.name }));
      await refresh();
    } catch (error) {
      removeError = toPresentedError(error).message;
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head
  ><title>{m.settings_head({ section: m.settings_rail_devices(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<div class="flex flex-col gap-10">
  <PageHeader
    title={m.settings_rail_devices()}
    description={m.settings_u4o_dev_lead({ vertical, name: ws.name })}
  >
    {#snippet actions()}
      {#if canManage && list && active.length > 0}
        <Button onclick={() => (pairOpen = true)} disabled={atCap} data-testid="pair-device">
          <Icon name="plus" size={16} />{m.settings_dev_pair()}
        </Button>
      {/if}
    {/snippet}
  </PageHeader>

  {#if !canManage}
    <ReadOnlyNote text={MANAGERS_PLUS} />
  {/if}

  {#if atCap}
    <Alert tone="info" title={m.settings_dev_limit_title()}>
      {m.settings_dev_limit_body({
        name: ws.name,
        active: list?.activeCount ?? 0,
        limit: list?.limit ?? 0,
      })}
    </Alert>
  {/if}

  {#if devices.isError && !list}
    <ErrorState
      level={3}
      title={m.settings_section_error_title({ what: m.settings_dev_noun() })}
      message={m.settings_section_error_body({ message: toPresentedError(devices.error).message })}
      onRetry={() => devices.refetch()}
      retrying={devices.isFetching}
      class="items-start text-left"
    />
  {:else if !list}
    <Section id="paired-devices" title={m.settings_dev_paired_devices()} loading>
      <ListSkeleton rows={3} />
    </Section>
  {:else}
    <Section
      id="paired-devices"
      title={m.settings_dev_paired_devices()}
      description={active.length ? m.settings_u4o_dev_online_note() : undefined}
    >
      {#snippet actions()}
        {#if active.length > 0 && showRing}
          <ProgressRing
            size="kpi"
            label={m.settings_u4o_dev_in_use()}
            value={list.activeCount}
            max={list.limit}
            display={String(list.activeCount)}
            maxDisplay={String(list.limit)}
            caption={m.settings_u4o_dev_in_use_of({ active: list.activeCount, limit: list.limit })}
            tone={atCap ? 'warning' : 'primary'}
          />
        {/if}
      {/snippet}
      {#if active.length === 0}
        <PageEmpty
          kind="first-run"
          icon="device-tablet"
          title={m.settings_dev_empty_title()}
          description={m.settings_u4o_dev_empty_desc({ vertical })}
          action={canManage
            ? { label: m.settings_dev_pair(), onclick: () => (pairOpen = true) }
            : null}
        />
      {:else}
        <div class="hidden md:block" data-testid="device-table">
          <Table.Root label={m.settings_dev_paired_devices()}>
            <Table.Header>
              <Table.Row>
                <Table.Head>{m.settings_dev_device()}</Table.Head>
                <Table.Head>{m.settings_dev_status()}</Table.Head>
                <Table.Head>{m.settings_dev_signed_in()}</Table.Head>
                <Table.Head>{m.settings_dev_paired()}</Table.Head>
                <Table.Head class="w-12"
                  ><span class="sr-only">{m.settings_keys_actions()}</span></Table.Head
                >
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
                        <span class="flex min-w-0 flex-wrap items-center gap-2">
                          <span class="font-medium break-words text-foreground">{d.name}</span>
                          {#if d.isHub}<Badge tone="info">{m.settings_dev_hub()}</Badge>{/if}
                        </span>
                        <span class="text-xs text-muted-foreground">{deviceSummary(d)}</span>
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
                      {#if d.registeredBy?.name}<span class="text-xs"
                          >{m.settings_dev_by({ name: d.registeredBy.name })}</span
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
                <span class="flex min-w-0 flex-wrap items-center gap-2">
                  <span class="text-sm font-medium break-words text-foreground">{d.name}</span>
                  {#if d.isHub}<Badge tone="info">{m.settings_dev_hub()}</Badge>{/if}
                </span>
                <span class="text-xs text-muted-foreground">{deviceSummary(d)}</span>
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

      <details class="group mt-3 text-sm">
        <summary
          class="flex min-h-11 cursor-pointer list-none items-center gap-2 font-medium text-foreground [&::-webkit-details-marker]:hidden"
        >
          <Icon
            name="chevron-right"
            size={16}
            class="transition-transform group-open:rotate-90 motion-reduce:transition-none"
          />
          {m.settings_dev_how()}
        </summary>
        <ol
          class="ml-6 flex list-decimal flex-col gap-1.5 pb-2 text-muted-foreground marker:text-muted-foreground"
        >
          <li>{m.settings_dev_how_1()}</li>
          <li>
            <RichText text={m.settings_dev_how_2({ pair: slot('pair') })}
              >{#snippet part()}<span class="text-foreground">{m.settings_dev_pair()}</span
                >{/snippet}</RichText
            >
          </li>
          <li>{m.settings_dev_how_3()}</li>
          <li>{m.settings_dev_how_4({ name: ws.name })}</li>
        </ol>
        <p class="ml-6 pb-2 text-muted-foreground">
          {m.settings_dev_how_remove()}
        </p>
      </details>
    </Section>

    <div data-testid="hub-section">
      <SettingsGroup
        id="lan-hub"
        title={m.settings_u4o_dev_hub_title({ vertical })}
        description={m.settings_u4o_dev_hub_desc({ vertical })}
      >
        {#if hub}
          {@const status = hubStatusText(hub, now)}
          <SettingRow
            label={hub.name}
            description={canManage
              ? m.settings_dev_hub_change_manage()
              : m.settings_dev_hub_change_other()}
          >
            {#snippet control()}<StatusBadge tone={status.tone} label={status.text} />{/snippet}
          </SettingRow>
        {:else}
          <SettingRow
            label={m.settings_dev_no_hub()}
            description={canManage
              ? m.settings_u4o_dev_no_hub_manage({ vertical })
              : m.settings_dev_no_hub_other()}
          >
            {#snippet control()}{/snippet}
          </SettingRow>
        {/if}
        {#if linkText}
          <SettingRow label={m.settings_u4o_dev_this_device()} description={linkText}>
            {#snippet control()}{/snippet}
          </SettingRow>
          {#if kitchen && link && link.state !== 'none'}
            <SettingRow
              indent
              label={m.settings_dev_kot_here()}
              description={m.settings_dev_kot_here_desc()}
            >
              {#snippet control()}
                <Switch bind:checked={() => kotsWithHub, (v) => changeKotsWithHub(v)} />
              {/snippet}
            </SettingRow>
          {/if}
          {#if link && link.state !== 'self' && link.source !== 'local'}
            <SettingRow
              indent
              layout="stacked"
              label={m.settings_dev_hub_address()}
              description={m.settings_dev_hub_address_hint()}
              error={addressError}
            >
              {#snippet control()}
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
                    class="w-48"
                  />
                  <Button type="submit" variant="outline" loading={addressSaving}
                    >{m.common_save()}</Button
                  >
                </form>
              {/snippet}
            </SettingRow>
          {/if}
        {/if}
      </SettingsGroup>
    </div>

    {#if removed.length}
      <Section
        id="removed-devices"
        title={m.settings_dev_removed_title()}
        count={removed.length}
        description={m.settings_dev_removed_desc()}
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
                <span class="text-sm font-medium break-words text-muted-foreground">{d.name}</span>
                <span class="text-xs text-muted-foreground">{revokedText(d, now)}</span>
              </div>
            </li>
          {/each}
        </ul>
      </Section>
    {/if}
  {/if}
</div>

{#snippet rowMenu(d: DeviceRow)}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <IconButton
          {...props}
          icon="more"
          variant="ghost"
          label={m.settings_keys_actions_for({ name: d.name })}
        />
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end">
      <DropdownMenu.Item onSelect={() => (editing = d)}
        ><Icon name="edit" size={16} />{m.common_edit()}</DropdownMenu.Item
      >
      {#if d.isHub}
        <DropdownMenu.Item onSelect={() => askHub(d, true)}
          ><Icon name="close" size={16} />{m.settings_dev_stop_hub()}</DropdownMenu.Item
        >
      {:else if canBeHub(d)}
        <DropdownMenu.Item onSelect={() => askHub(d, false)}
          ><Icon name="printer-network" size={16} />{m.settings_dev_make_hub()}</DropdownMenu.Item
        >
      {/if}
      <DropdownMenu.Separator />
      <DropdownMenu.Item onSelect={() => askRemove(d)} class="text-destructive"
        ><Icon name="trash" size={16} />{m.common_remove()}</DropdownMenu.Item
      >
    </DropdownMenu.Content>
  </DropdownMenu.Root>
{/snippet}

<PairDeviceDialog bind:open={pairOpen} {ws} onPaired={() => void refresh()} />

<EditDeviceDialog
  bind:target={editing}
  {ws}
  onSaved={(d) => {
    toast.success(m.settings_dev_saved_toast({ name: d.name }));
    void refresh();
  }}
/>

<ConfirmDialog
  bind:open={hubOpen}
  title={hubTarget
    ? hubClearing
      ? m.settings_dev_stop_hub_q({ name: hubTarget.name })
      : m.settings_dev_make_hub_q({ name: hubTarget.name })
    : m.settings_u4o_dev_hub_title({ vertical })}
  description={hubClearing
    ? m.settings_u4o_dev_stop_hub_desc({ vertical })
    : m.settings_u4o_dev_make_hub_desc({ vertical })}
  confirmLabel={hubClearing ? m.settings_dev_stop_hub() : m.settings_dev_make_hub()}
  busy={hubBusy}
  onConfirm={saveHub}
>
  {#if !hubClearing && hub && hubTarget && hub.id !== hubTarget.id}
    <p class="text-sm text-muted-foreground">{m.settings_dev_old_hub({ name: hub.name })}</p>
  {/if}
  {#if hubError}<Alert tone="destructive">{hubError}</Alert>{/if}
</ConfirmDialog>

<ConfirmDialog
  bind:open={removeOpen}
  title={removing
    ? m.settings_dev_remove_q({ name: removing.name })
    : m.settings_dev_remove_device_q()}
  description={m.settings_dev_remove_desc()}
  confirmLabel={m.settings_dev_remove_device()}
  tone="destructive"
  {busy}
  confirmDisabled={unsentHere > 0 && !loseUnsent}
  onConfirm={remove}
>
  {#if unsentHere > 0}
    <Alert tone="warning" role="none" title={m.settings_dev_unsent_title()}>
      {m.settings_dev_unsent_body({ count: unsentHere })}
    </Alert>
    <Field.Root orientation="horizontal" class="items-start">
      <Checkbox bind:checked={loseUnsent} class="mt-0.5" />
      <div class="flex flex-col gap-0.5">
        <Field.Label>{m.settings_dev_lose_them()}</Field.Label>
        <Field.Description>{m.settings_dev_recorded()}</Field.Description>
      </div>
    </Field.Root>
  {:else}
    <p class="text-sm text-muted-foreground">
      {m.settings_dev_offline_first()}
    </p>
  {/if}
  <Field.Root orientation="horizontal" class="items-start">
    <Checkbox bind:checked={wipe} class="mt-0.5" />
    <div class="flex flex-col gap-0.5">
      <Field.Label>{m.settings_dev_erase()}</Field.Label>
      <Field.Description>
        {m.settings_u4_dev_erase_desc({ vertical: businessVertical() })}
      </Field.Description>
    </div>
  </Field.Root>
  {#if removeError}<Alert tone="destructive">{removeError}</Alert>{/if}
</ConfirmDialog>
