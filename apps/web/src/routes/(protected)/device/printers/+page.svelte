<script lang="ts">
  import {
    describeTarget,
    findSamePrinter,
    isLabelPrinter,
    removePrinter,
    upsertPrinter,
    type ConfiguredPrinter,
    type DevicePrinterConfig,
    type NativePrintTransport,
    type PrinterStatus,
    type TransportAvailability,
  } from '@ocopus/client-core';
  import {
    Alert,
    Button,
    ConfirmDialog,
    Field,
    Icon,
    PageHeader,
    Select,
    SettingsGroup,
    Skeleton,
    StatusBadge,
    Switch,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { onMount } from 'svelte';
  import { invalidate } from '$app/navigation';
  import AccountShell from '$lib/account/AccountShell.svelte';
  import { publicEnv } from '$lib/env';
  import { devicePrinting, printRuntime, tillPrinterFor } from '$lib/print/device-printing.svelte';
  import PrinterDialog from '$lib/print/PrinterDialog.svelte';
  import {
    TRANSPORT_ICONS,
    paperLabel,
    printerRoles,
    statusView,
    withStationPrinter,
  } from '$lib/print/setup';
  import { failureMessage } from '$lib/print/till';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import type { PageProps } from './$types';

  /**
   * Account › This device › Printers (TAURI-05 / NAT-05; tauri-offline-brief
   * §3.10, native-apps-brief §4.5): this device's receipt and kitchen
   * printers, which kitchen station prints where, and the cash drawer. Saved
   * on the device (phase 1). In the web app tickets print through the print
   * dialog, so the page explains that instead.
   */
  let { data }: PageProps = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;
  const runtime = printRuntime();

  devicePrinting.load();
  const cfg = $derived(devicePrinting.config);
  const stationNames = $derived(new Map(data.stations.map((s) => [s.id, s.name])));
  // RX-14: receipt printers take receipts, KOTs and stations; label printers take tags.
  const printerOptions = $derived(
    cfg.printers.filter((p) => !isLabelPrinter(p)).map((p) => ({ value: p.id, label: p.name })),
  );
  const labelPrinters = $derived(cfg.printers.filter(isLabelPrinter));

  let transport = $state.raw<NativePrintTransport | null>(null);
  let availability = $state.raw<TransportAvailability | null>(null);
  let ready = $state(false);
  let statuses = $state<Record<string, PrinterStatus | 'checking'>>({});
  let dialogOpen = $state(false);
  let editing = $state.raw<ConfiguredPrinter | null>(null);
  let removing = $state.raw<ConfiguredPrinter | null>(null);
  let busy = $state<string | null>(null);

  onMount(() => {
    if (!runtime) return;
    void (async () => {
      transport = await devicePrinting.transport();
      await refreshAvailability();
      ready = true;
      void checkAll();
    })();
  });

  async function refreshAvailability() {
    if (!transport) return;
    try {
      availability = await transport.availability();
    } catch {
      // The plugin is local: a failed read means "nothing beyond LAN".
      availability = null;
    }
  }

  function save(next: DevicePrinterConfig) {
    devicePrinting.save(next);
  }

  function till() {
    return tillPrinterFor(transport!, () => devicePrinting.config);
  }

  async function check(p: ConfiguredPrinter) {
    if (!transport) return;
    statuses = { ...statuses, [p.id]: 'checking' };
    try {
      // Await first: the spread must read the map after the other checks landed.
      const result = await transport.status(p.target);
      statuses = { ...statuses, [p.id]: result };
    } catch (e) {
      statuses = {
        ...statuses,
        [p.id]: { online: false, paperOut: null, coverOpen: null, message: failureMessage(e) },
      };
    }
  }

  const checkAll = () => Promise.all(cfg.printers.map(check));

  async function testPrint(p: ConfiguredPrinter) {
    if (!transport) return;
    busy = `test:${p.id}`;
    try {
      const r = await till().testPrint(p, appName);
      toast.success(m.device_printers_test_sent({ name: p.name }), {
        description: m.device_printers_test_stats({ bytes: String(r.bytes), ms: String(r.ms) }),
      });
    } catch (e) {
      toast.error(m.device_printers_test_failed({ name: p.name }), {
        description: failureMessage(e),
      });
    } finally {
      busy = null;
    }
  }

  async function testDrawer() {
    const p = cfg.printers.find((x) => x.id === cfg.receiptPrinterId);
    if (!transport || !p) return;
    busy = 'drawer';
    try {
      await till().testDrawer(p);
      toast.success(m.device_printers_drawer_sent());
    } catch (e) {
      toast.error(m.device_printers_drawer_failed(), { description: failureMessage(e) });
    } finally {
      busy = null;
    }
  }

  function add() {
    editing = null;
    dialogOpen = true;
  }

  function edit(p: ConfiguredPrinter) {
    editing = p;
    dialogOpen = true;
  }

  function saved(p: ConfiguredPrinter) {
    const same = findSamePrinter(cfg, p);
    if (same && same.id !== p.id) {
      toast.error(m.device_printers_duplicate({ name: same.name }));
      return;
    }
    save(upsertPrinter(cfg, p));
    dialogOpen = false;
    toast.success(editing ? m.device_printers_saved() : m.device_printers_added({ name: p.name }));
    void check(p);
  }

  function confirmRemove() {
    if (!removing) return;
    const name = removing.name;
    save(removePrinter(cfg, removing.id));
    removing = null;
    toast.success(m.device_printers_removed({ name }));
  }

  const setReceipt = (v: string) => save({ ...cfg, receiptPrinterId: v || null });
  const setKot = (v: string) => save({ ...cfg, kotPrinterId: v || null });
  const setDrawer = (on: boolean) => save({ ...cfg, cashDrawer: on });
  const setBillLocal = (on: boolean) => save({ ...cfg, billLocalLine: on });
  const setLabel = (v: string) => save({ ...cfg, labelPrinterId: v || null });

  const NONE = '';
  const receiptOptions = $derived([
    { value: NONE, label: m.device_printers_print_dialog() },
    ...printerOptions,
  ]);
  const kotOptions = $derived([
    { value: NONE, label: m.device_printers_print_dialog() },
    ...printerOptions,
  ]);
  const labelOptions = $derived([
    { value: NONE, label: m.device_printers_tags_sheet() },
    ...labelPrinters.map((p) => ({ value: p.id, label: p.name })),
  ]);
  const stationOptions = $derived([
    { value: NONE, label: m.device_printers_same_as_kitchen() },
    ...printerOptions,
  ]);
</script>

<svelte:head><title>{m.device_printers_page_title({ app: appName })}</title></svelte:head>

<AccountShell user={data.user} deletion={data.deletion}>
  <a
    href="/dashboard/device"
    class="-mt-2 mb-4 inline-flex min-h-11 items-center gap-1.5 self-start rounded-md text-sm font-medium text-muted-foreground hover:text-foreground"
  >
    <Icon name="arrow-left" size={16} />{m.device_page_title()}
  </a>

  <PageHeader
    class="pb-8 sm:pb-10"
    title={m.device_page_printers()}
    description={m.device_printers_lead()}
  >
    {#snippet actions()}
      {#if transport && ready && cfg.printers.length > 0}
        <Button size="touch" onclick={add}
          ><Icon name="plus" size={20} />{m.device_printers_add()}</Button
        >
      {/if}
    {/snippet}
  </PageHeader>

  {#if !data.app || !runtime}
    <StateNotice
      icon="printer"
      title={m.device_printers_web_title({ app: appName })}
      body={m.device_printers_web_body()}
    />
  {:else if !ready}
    <ul class="divide-y" aria-hidden="true">
      {#each [0, 1] as i (i)}
        <li class="flex items-center gap-3 py-4">
          <Skeleton class="size-10 rounded-lg" />
          <div class="flex flex-1 flex-col gap-1.5">
            <Skeleton class="h-4 w-32" />
            <Skeleton class="h-3.5 w-48" />
          </div>
          <Skeleton class="h-12 w-28 rounded-md" />
        </li>
      {/each}
    </ul>
  {:else}
    <SettingsGroup
      class="pb-8"
      id="printers-list"
      title={m.device_page_printers()}
      description={runtime === 'tauri'
        ? m.device_printers_list_desktop()
        : m.device_printers_list_mobile()}
    >
      <div class="flex min-w-0 flex-col gap-5">
        {#if cfg.printers.length === 0}
          <StateNotice
            level={3}
            icon="printer"
            title={m.device_printers_none_title()}
            body={m.device_printers_none_body()}
          >
            {#snippet actions()}
              <Button size="touch" onclick={add}
                ><Icon name="plus" size={20} />{m.device_printers_add()}</Button
              >
            {/snippet}
          </StateNotice>
        {:else}
          <ul class="-my-3 divide-y">
            {#each cfg.printers as p (p.id)}
              {@const status = statusView(statuses[p.id])}
              {@const roles = printerRoles(p, cfg, stationNames)}
              {@const raw = statuses[p.id]}
              <li class="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:gap-4">
                <div class="flex min-w-0 flex-1 items-start gap-3">
                  <span
                    class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
                    aria-hidden="true"
                  >
                    <Icon name={TRANSPORT_ICONS[p.target.transport]} size={20} />
                  </span>
                  <div class="flex min-w-0 flex-col gap-0.5">
                    <div class="flex flex-wrap items-center gap-2">
                      <p class="font-medium text-foreground">{p.name}</p>
                      {#if status}<StatusBadge tone={status.tone} label={status.label} />{/if}
                    </div>
                    <p class="text-sm break-words text-muted-foreground">
                      {describeTarget(p.target)} · {paperLabel(p)}
                    </p>
                    {#if roles.length}
                      <p class="text-sm text-muted-foreground">
                        {m.device_printers_prints({ roles: roles.join(', ') })}
                      </p>
                    {/if}
                    {#if raw && raw !== 'checking' && !raw.online && raw.message}
                      <p class="text-sm text-pretty text-destructive">{raw.message}</p>
                    {/if}
                  </div>
                </div>
                <div class="flex flex-nowrap items-center gap-1 pl-13 sm:pl-0">
                  <Button
                    variant="outline"
                    size="touch"
                    loading={busy === `test:${p.id}`}
                    onclick={() => testPrint(p)}
                  >
                    {m.device_printers_test_print()}
                  </Button>
                  <Button
                    variant="ghost"
                    size="touch"
                    aria-label={m.device_printers_edit_aria({ name: p.name })}
                    onclick={() => edit(p)}
                  >
                    <Icon name="edit" size={20} />{m.common_edit()}
                  </Button>
                  <Button
                    variant="ghost"
                    size="touch"
                    aria-label={m.device_printers_remove_aria({ name: p.name })}
                    onclick={() => (removing = p)}
                  >
                    <Icon name="trash" size={20} /><span class="sr-only sm:not-sr-only"
                      >{m.common_remove()}</span
                    >
                  </Button>
                </div>
              </li>
            {/each}
          </ul>
          <Button variant="ghost" size="touch" class="self-start" onclick={() => void checkAll()}>
            <Icon name="refresh" size={20} />{m.device_printers_check()}
          </Button>
        {/if}
      </div>
    </SettingsGroup>

    {#if cfg.printers.length > 0}
      <SettingsGroup
        class="pb-8"
        id="printers-routing"
        title={m.device_printers_routing_title()}
        description={m.device_printers_routing_description()}
      >
        <div class="flex min-w-0 flex-col gap-5">
          <Field.Root>
            <Field.Label>{m.device_printers_receipts()}</Field.Label>
            <Select
              value={cfg.receiptPrinterId ?? NONE}
              options={receiptOptions}
              onValueChange={setReceipt}
              class="h-12"
            />
          </Field.Root>
          <Field.Root
            orientation="horizontal"
            disabled={!cfg.receiptPrinterId}
            class="flex-nowrap items-start justify-between gap-6"
          >
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <Field.Label>{m.print_setup_bill_local_label()}</Field.Label>
              <Field.Description>{m.print_setup_bill_local_description()}</Field.Description>
            </div>
            <Switch bind:checked={() => cfg.billLocalLine, setBillLocal} class="mt-0.5" />
          </Field.Root>
          <Field.Root>
            <Field.Label>{m.device_printers_kitchen_tickets()}</Field.Label>
            <Field.Description>
              {m.device_printers_kitchen_hint()}
            </Field.Description>
            <Select
              value={cfg.kotPrinterId ?? NONE}
              options={kotOptions}
              onValueChange={setKot}
              class="h-12"
            />
          </Field.Root>

          {#if labelPrinters.length > 0}
            <Field.Root>
              <Field.Label>{m.device_printers_tags()}</Field.Label>
              <Field.Description>{m.device_printers_tags_hint()}</Field.Description>
              <Select
                value={cfg.labelPrinterId ?? NONE}
                options={labelOptions}
                onValueChange={setLabel}
                class="h-12"
              />
            </Field.Root>
          {/if}

          {#if data.stationsError}
            <Alert tone="destructive">
              {m.device_printers_stations_failed({ error: data.stationsError })}
              <Button
                variant="link"
                class="h-auto px-1"
                onclick={() => invalidate('app:printer-stations')}>{m.common_try_again()}</Button
              >
            </Alert>
          {:else if !data.business}
            <p class="text-sm text-pretty text-muted-foreground">
              {m.device_printers_open_business()}
            </p>
          {:else if data.stations.length > 0}
            <div class="flex flex-col gap-1 border-t pt-5">
              <h3 class="text-sm font-semibold text-foreground">{m.device_printers_stations()}</h3>
              <p class="text-sm text-muted-foreground">
                {m.device_printers_at_business({ business: data.business.name })}
              </p>
            </div>
            <ul class="-mt-2 divide-y">
              {#each data.stations as s (s.id)}
                <li class="py-3">
                  <Field.Root
                    orientation="horizontal"
                    class="flex-wrap items-center justify-between gap-x-6 gap-y-2"
                  >
                    <Field.Label class="min-w-32 flex-1">{s.name}</Field.Label>
                    <Select
                      value={cfg.stationPrinters[s.id] ?? NONE}
                      options={stationOptions}
                      onValueChange={(v) => save(withStationPrinter(cfg, s.id, v))}
                      class="h-12 w-full sm:w-72"
                    />
                  </Field.Root>
                </li>
              {/each}
            </ul>
          {/if}
        </div>
      </SettingsGroup>

      <SettingsGroup
        class="pb-8"
        id="printers-drawer"
        title={m.device_printers_drawer_title()}
        description={m.device_printers_drawer_description()}
      >
        <div class="flex min-w-0 flex-col gap-5">
          <Field.Root
            orientation="horizontal"
            disabled={!cfg.receiptPrinterId}
            class="flex-nowrap items-start justify-between gap-6"
          >
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <Field.Label>{m.device_printers_drawer_label()}</Field.Label>
              <Field.Description>
                {cfg.receiptPrinterId
                  ? m.device_printers_drawer_managers()
                  : m.device_printers_drawer_choose()}
              </Field.Description>
            </div>
            <Switch bind:checked={() => cfg.cashDrawer, setDrawer} class="mt-0.5" />
          </Field.Root>
          {#if cfg.cashDrawer && cfg.receiptPrinterId}
            <Button
              variant="outline"
              size="touch"
              class="self-start"
              loading={busy === 'drawer'}
              onclick={testDrawer}
            >
              <Icon name="cash" size={20} />{m.device_printers_drawer_test()}
            </Button>
          {/if}
        </div>
      </SettingsGroup>
    {/if}

    {#if transport}
      <PrinterDialog
        open={dialogOpen}
        {editing}
        {availability}
        {transport}
        onSave={saved}
        onTest={testPrint}
        onOpenChange={(o) => (dialogOpen = o)}
        onAvailabilityChange={() => void refreshAvailability()}
      />
    {/if}

    <ConfirmDialog
      open={!!removing}
      title={removing?.name
        ? m.device_printers_remove_title({ name: removing.name })
        : m.device_printers_remove_title_generic()}
      description={m.device_printers_remove_body()}
      confirmLabel={m.device_printers_remove_confirm()}
      tone="destructive"
      onConfirm={confirmRemove}
      onCancel={() => (removing = null)}
    />
  {/if}
</AccountShell>
