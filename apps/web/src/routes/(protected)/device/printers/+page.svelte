<script lang="ts">
  import {
    describeTarget,
    findSamePrinter,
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
    Select,
    Skeleton,
    StatusBadge,
    Switch,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { onMount } from 'svelte';
  import { invalidate } from '$app/navigation';
  import AccountShell from '$lib/account/AccountShell.svelte';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import SettingsSection from '$lib/account/SettingsSection.svelte';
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
  const printerOptions = $derived(cfg.printers.map((p) => ({ value: p.id, label: p.name })));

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
      toast.success(`Test page sent to ${p.name}`, {
        description: `${r.bytes} bytes in ${r.ms} ms`,
      });
    } catch (e) {
      toast.error(`Couldn’t print on ${p.name}`, { description: failureMessage(e) });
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
      toast.success('Drawer pulse sent');
    } catch (e) {
      toast.error('The drawer didn’t open', { description: failureMessage(e) });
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
      toast.error(`That printer is already set up as “${same.name}”`);
      return;
    }
    save(upsertPrinter(cfg, p));
    dialogOpen = false;
    toast.success(editing ? 'Printer saved' : `${p.name} added`);
    void check(p);
  }

  function confirmRemove() {
    if (!removing) return;
    const name = removing.name;
    save(removePrinter(cfg, removing.id));
    removing = null;
    toast.success(`${name} removed`);
  }

  const setReceipt = (v: string) => save({ ...cfg, receiptPrinterId: v || null });
  const setKot = (v: string) => save({ ...cfg, kotPrinterId: v || null });
  const setDrawer = (on: boolean) => save({ ...cfg, cashDrawer: on });
  const setBillLocal = (on: boolean) => save({ ...cfg, billLocalLine: on });

  const NONE = '';
  const receiptOptions = $derived([
    { value: NONE, label: 'Print dialog (no printer)' },
    ...printerOptions,
  ]);
  const kotOptions = $derived([
    { value: NONE, label: 'Print dialog (no printer)' },
    ...printerOptions,
  ]);
  const stationOptions = $derived([
    { value: NONE, label: 'Same as kitchen tickets' },
    ...printerOptions,
  ]);
</script>

<svelte:head><title>Printers · {appName}</title></svelte:head>

<AccountShell user={data.user} deletion={data.deletion}>
  <a
    href="/dashboard/device"
    class="-mt-2 mb-4 inline-flex min-h-11 items-center gap-1.5 self-start rounded-md text-sm font-medium text-muted-foreground hover:text-foreground"
  >
    <Icon name="arrow-left" size={16} />This device
  </a>

  <PageHeader
    title="Printers"
    lead="Receipt and kitchen printers this device prints to directly, without the print dialog. Saved on this device."
  >
    {#snippet actions()}
      {#if transport && ready}
        <Button size="touch" onclick={add}><Icon name="plus" size={20} />Add printer</Button>
      {/if}
    {/snippet}
  </PageHeader>

  {#if !data.app || !runtime}
    <StateNotice
      icon="printer"
      title="Receipt printers connect to the {appName} app"
      body="Here, receipts and kitchen tickets print through your browser’s print dialog. Install the app on the till to print straight to a network, Bluetooth, USB or built-in printer."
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
    <SettingsSection
      id="printers-list"
      title="Printers"
      description={runtime === 'tauri'
        ? 'Network printers are best for kitchens. A USB printer at the counter is used through its Windows driver.'
        : 'Network printers are best for kitchens. Bluetooth suits a small printer next to a phone or tablet.'}
    >
      {#if cfg.printers.length === 0}
        <StateNotice
          level={3}
          icon="printer"
          title="No printers yet"
          body="Until you add one, receipts and kitchen tickets open the print dialog."
        >
          {#snippet actions()}
            <Button size="touch" onclick={add}><Icon name="plus" size={20} />Add printer</Button>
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
                    <p class="text-sm text-muted-foreground">Prints {roles.join(', ')}</p>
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
                  Test print
                </Button>
                <Button
                  variant="ghost"
                  size="touch"
                  aria-label="Edit {p.name}"
                  onclick={() => edit(p)}
                >
                  <Icon name="edit" size={20} />Edit
                </Button>
                <Button
                  variant="ghost"
                  size="touch"
                  aria-label="Remove {p.name}"
                  onclick={() => (removing = p)}
                >
                  <Icon name="trash" size={20} /><span class="sr-only sm:not-sr-only">Remove</span>
                </Button>
              </div>
            </li>
          {/each}
        </ul>
        <Button variant="ghost" size="touch" class="self-start" onclick={() => void checkAll()}>
          <Icon name="refresh" size={20} />Check printers
        </Button>
      {/if}
    </SettingsSection>

    {#if cfg.printers.length > 0}
      <SettingsSection
        id="printers-routing"
        title="What prints where"
        description="Each kitchen station’s tickets carry only its own items. A station without a printer here uses the kitchen tickets printer."
      >
        <Field.Root>
          <Field.Label>Receipts</Field.Label>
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
          <Field.Label>Kitchen tickets</Field.Label>
          <Field.Description>
            Items no station below takes, or the whole ticket when there are no stations.
          </Field.Description>
          <Select
            value={cfg.kotPrinterId ?? NONE}
            options={kotOptions}
            onValueChange={setKot}
            class="h-12"
          />
        </Field.Root>

        {#if data.stationsError}
          <Alert tone="destructive">
            Couldn’t load the kitchen stations. {data.stationsError}
            <Button
              variant="link"
              class="h-auto px-1"
              onclick={() => invalidate('app:printer-stations')}>Try again</Button
            >
          </Alert>
        {:else if !data.business}
          <p class="text-sm text-pretty text-muted-foreground">
            Open a business on this device once to send each kitchen station to its own printer.
          </p>
        {:else if data.stations.length > 0}
          <div class="flex flex-col gap-1 border-t pt-5">
            <h3 class="text-sm font-semibold text-foreground">Kitchen stations</h3>
            <p class="text-sm text-muted-foreground">At {data.business.name}.</p>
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
      </SettingsSection>

      <SettingsSection
        id="printers-drawer"
        title="Cash drawer"
        description="A drawer plugged into the receipt printer’s drawer port."
      >
        <Field.Root
          orientation="horizontal"
          disabled={!cfg.receiptPrinterId}
          class="flex-nowrap items-start justify-between gap-6"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>Open the drawer on cash payments</Field.Label>
            <Field.Description>
              {cfg.receiptPrinterId
                ? 'Managers can also open it from the till menu. Each of those opens is recorded with their name.'
                : 'Choose a receipt printer first.'}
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
            <Icon name="cash" size={20} />Test the drawer
          </Button>
        {/if}
      </SettingsSection>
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
      title="Remove {removing?.name ?? 'printer'}?"
      description="Its receipts and stations go back to the print dialog until you choose another printer."
      confirmLabel="Remove printer"
      tone="destructive"
      onConfirm={confirmRemove}
      onCancel={() => (removing = null)}
    />
  {/if}
</AccountShell>
