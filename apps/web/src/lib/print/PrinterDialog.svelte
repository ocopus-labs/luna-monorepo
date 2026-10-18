<script lang="ts">
  import {
    CODEPAGE_MAPPINGS,
    describeTarget,
    parseLanAddress,
    type CodepageMapping,
    type ConfiguredPrinter,
    type DiscoveredPrinter,
    type NativePrintTransport,
    type PaperWidth,
    type PrinterTarget,
    type PrinterTransport,
    type TransportAvailability,
  } from '@ocopus/client-core';
  import {
    Alert,
    Button,
    Dialog,
    Field,
    Icon,
    Input,
    RadioGroup,
    SegmentedControl,
    Select,
    Skeleton,
    Switch,
  } from '@ocopus/ui';
  import { LOCALE_NAMES, LUNA_LOCALES, type LunaLocale } from '@ocopus/i18n';
  import { m } from '@ocopus/i18n/messages';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { failureMessage } from './till';
  import { TRANSPORT_ICONS, TRANSPORT_LABELS, offeredTransports } from './setup';

  /**
   * Add or edit one printer (TAURI-05 / NAT-05): how it's connected (network
   * address, a paired Bluetooth printer, a USB printer, the built-in one),
   * its name, paper width and how it prints. Test print works before saving,
   * so a wrong address shows up here, not at the first order.
   */
  interface Props {
    open: boolean;
    /** The printer being edited; null adds one. */
    editing: ConfiguredPrinter | null;
    availability: TransportAvailability | null;
    transport: NativePrintTransport;
    onSave: (printer: ConfiguredPrinter) => void;
    onTest: (printer: ConfiguredPrinter) => Promise<void>;
    onOpenChange: (open: boolean) => void;
    /** Re-reads availability after a permission prompt. */
    onAvailabilityChange: () => void;
  }

  let {
    open,
    editing,
    availability,
    transport,
    onSave,
    onTest,
    onOpenChange,
    onAvailabilityChange,
  }: Props = $props();

  const offered = $derived(offeredTransports(availability));

  let kind = $state<PrinterTransport>('lan');
  let name = $state('');
  let host = $state('');
  let port = $state('9100');
  let picked = $state('');
  let paper = $state<PaperWidth>(80);
  let raster = $state(false);
  let codepage = $state<CodepageMapping>('epson');
  /** i18n PR 3: the printer's ticket language; `DEVICE` = follow this device. */
  const DEVICE = 'device';
  let language = $state<LunaLocale | typeof DEVICE>(DEVICE);
  const languageOptions = $derived([
    {
      value: DEVICE,
      label: m.print_setup_language_device({ language: LOCALE_NAMES[i18n.locale].native }),
    },
    ...LUNA_LOCALES.map((l) => ({ value: l, label: LOCALE_NAMES[l].native })),
  ]);
  let found = $state<DiscoveredPrinter[] | null>(null);
  let finding = $state(false);
  let findError = $state<string | null>(null);
  let error = $state<string | null>(null);
  let testing = $state(false);

  // Fill the form each time it opens.
  let wasOpen = false;
  $effect(() => {
    if (open && !wasOpen) reset();
    wasOpen = open;
  });

  function reset() {
    const p = editing;
    kind = p?.target.transport ?? offered[0] ?? 'lan';
    name = p?.name ?? '';
    host = p?.target.transport === 'lan' ? p.target.host : '';
    port = p?.target.transport === 'lan' ? String(p.target.port) : '9100';
    picked = p ? keyOf(p.target) : '';
    paper = p?.paperWidth ?? (kind === 'sunmi' ? 58 : 80);
    raster = p?.mode === 'raster';
    codepage = p?.codepageMapping ?? (kind === 'sunmi' ? 'sunmi' : 'epson');
    language = p?.language ?? DEVICE;
    error = null;
    found = null;
    findError = null;
    if (kind !== 'lan') void find(kind);
  }

  function keyOf(t: PrinterTarget): string {
    return t.transport === 'bluetooth'
      ? t.address
      : t.transport === 'usb'
        ? `${t.vendorId}:${t.productId}`
        : t.transport === 'system'
          ? `system:${t.name}`
          : t.transport;
  }

  async function find(t: PrinterTransport) {
    if (t === 'lan') return;
    finding = true;
    findError = null;
    try {
      found = await transport.discover(t);
      if (!picked && found.length === 1) choose(found[0]!);
    } catch (e) {
      found = null;
      findError = failureMessage(e);
    } finally {
      finding = false;
    }
  }

  function switchKind(v: string) {
    kind = v as PrinterTransport;
    picked = '';
    found = null;
    error = null;
    if (kind === 'sunmi') {
      paper = 58;
      codepage = 'sunmi';
    }
    void find(kind);
  }

  function choose(p: DiscoveredPrinter) {
    picked = keyOf(p.target);
    if (!name.trim()) name = p.name;
  }

  async function allowBluetooth() {
    try {
      await transport.requestAccess({ transport: 'bluetooth', address: '00:00:00:00:00:00' });
    } finally {
      onAvailabilityChange();
      void find('bluetooth');
    }
  }

  const needsBluetoothPermission = $derived(
    kind === 'bluetooth' && availability !== null && !availability.bluetoothPermission,
  );

  const options = $derived(
    (found ?? []).map((p) => ({
      value: keyOf(p.target),
      label: p.name,
      description: p.needsPermission
        ? `${p.detail ?? ''} · asks for access when saved`.replace(/^ · /, '')
        : (p.detail ?? undefined),
    })),
  );

  /** The printer the form describes, or a sentence saying what's missing. */
  function targetOf(): PrinterTarget | string {
    if (kind === 'lan') {
      return (
        parseLanAddress(host, port) ??
        'Enter the printer’s IP address (like 192.168.1.50) and port.'
      );
    }
    if (kind === 'sunmi' || kind === 'imin') return { transport: kind };
    const listed = (found ?? []).find((p) => keyOf(p.target) === picked)?.target;
    if (listed) return listed;
    if (editing && keyOf(editing.target) === picked) return editing.target;
    return kind === 'bluetooth'
      ? 'Choose a paired printer.'
      : kind === 'system'
        ? 'Choose a printer.'
        : 'Choose a USB printer.';
  }

  function draft(): ConfiguredPrinter | string {
    const target = targetOf();
    if (typeof target === 'string') return target;
    return {
      id: editing?.id ?? crypto.randomUUID(),
      name: name.trim().slice(0, 40) || TRANSPORT_LABELS[kind] + ' printer',
      target,
      paperWidth: paper,
      mode: raster ? 'raster' : 'text',
      ...(codepage !== 'epson' && { codepageMapping: codepage }),
      ...(language !== DEVICE && { language }),
    };
  }

  async function ensureAccess(p: ConfiguredPrinter): Promise<boolean> {
    if (p.target.transport !== 'usb') return true;
    const entry = (found ?? []).find((f) => keyOf(f.target) === keyOf(p.target));
    if (!entry?.needsPermission) return true;
    return transport.requestAccess(p.target);
  }

  async function test() {
    const p = draft();
    if (typeof p === 'string') {
      error = p;
      return;
    }
    error = null;
    testing = true;
    try {
      if (!(await ensureAccess(p))) {
        error = 'Android didn’t allow access to the USB printer.';
        return;
      }
      await onTest(p);
    } finally {
      testing = false;
    }
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    const p = draft();
    if (typeof p === 'string') {
      error = p;
      return;
    }
    if (!(await ensureAccess(p))) {
      error = 'Android didn’t allow access to the USB printer.';
      return;
    }
    onSave(p);
  }

  const CODEPAGE_LABELS: Record<CodepageMapping, string> = {
    epson: 'Most printers (Epson compatible)',
    xprinter: 'Xprinter',
    sunmi: 'Sunmi',
    'pos-5890': 'POS-5890 / Goojprt',
    'pos-8360': 'POS-8360',
    bixolon: 'Bixolon',
    citizen: 'Citizen',
    star: 'Star (ESC/POS mode)',
    hp: 'HP',
    mpt: 'MPT',
    youku: 'Youku',
  };
</script>

<Dialog.Root {open} {onOpenChange}>
  <Dialog.Content class="max-w-lg">
    <Dialog.Header>
      <Dialog.Title>{editing ? 'Edit printer' : 'Add a printer'}</Dialog.Title>
      <Dialog.Description>
        Tickets go straight to the printer, without the print dialog.
      </Dialog.Description>
    </Dialog.Header>

    <form class="flex flex-col gap-6" onsubmit={save} novalidate>
      {#if offered.length > 1}
        <Field.Root>
          <Field.Label>Connected by</Field.Label>
          <SegmentedControl
            size="touch"
            block
            value={kind}
            onValueChange={switchKind}
            options={offered.map((t) => ({
              value: t,
              label: TRANSPORT_LABELS[t],
              icon: TRANSPORT_ICONS[t],
            }))}
          />
        </Field.Root>
      {/if}

      {#if kind === 'lan'}
        <div class="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-3">
          <Field.Root required>
            <Field.Label>IP address</Field.Label>
            <Input
              bind:value={host}
              inputmode="decimal"
              autocomplete="off"
              autocapitalize="off"
              spellcheck={false}
              placeholder="192.168.1.50"
              class="h-12"
            />
          </Field.Root>
          <Field.Root>
            <Field.Label>Port</Field.Label>
            <Input bind:value={port} inputmode="numeric" autocomplete="off" class="h-12" />
          </Field.Root>
        </div>
        <p class="-mt-3 text-sm text-pretty text-muted-foreground">
          Print the printer’s self-test page (hold the feed button while switching it on) to see its
          address. Give it a fixed address on the router so it doesn’t change.
        </p>
      {:else if kind === 'sunmi'}
        <div class="flex items-start gap-3">
          <Icon name="printer" class="mt-0.5 shrink-0 text-muted-foreground" />
          <p class="text-sm text-pretty text-muted-foreground">
            The printer built into this Sunmi terminal. Nothing to connect.
          </p>
        </div>
      {:else if needsBluetoothPermission}
        <div class="flex flex-col items-start gap-3">
          <p class="text-sm text-pretty text-muted-foreground">
            To list your Bluetooth printers, allow Nearby devices. It’s only used to connect to
            printers you’ve paired.
          </p>
          <Button variant="outline" size="touch" onclick={allowBluetooth}>
            <Icon name="bluetooth" size={20} />Allow Nearby devices
          </Button>
        </div>
      {:else}
        <Field.Root required>
          <Field.Label
            >{kind === 'bluetooth'
              ? 'Paired printer'
              : kind === 'system'
                ? 'Printer in Windows'
                : 'USB printer'}</Field.Label
          >
          <Field.Description>
            {kind === 'bluetooth'
              ? 'Pair it first in Android Settings › Bluetooth (the PIN is usually 0000 or 1234).'
              : kind === 'system'
                ? 'A USB receipt printer installed with its Windows driver (or “Generic / Text Only”). Tickets go to it as raw ESC/POS.'
                : 'Plug it in with an OTG cable. Android asks once to allow access.'}
          </Field.Description>
          {#if finding && !found}
            <div class="flex flex-col gap-2" aria-hidden="true">
              <Skeleton class="h-14 w-full rounded-xl" />
              <Skeleton class="h-14 w-full rounded-xl" />
            </div>
          {:else if findError}
            <Alert tone="destructive">{findError}</Alert>
          {:else if options.length === 0}
            <p class="text-sm text-muted-foreground">
              {kind === 'bluetooth'
                ? 'No paired Bluetooth devices yet.'
                : kind === 'system'
                  ? 'No printers are installed in Windows. Install the printer’s driver, then look again.'
                  : 'No USB printer is plugged in.'}
            </p>
          {:else}
            <RadioGroup
              variant="card"
              value={picked}
              {options}
              onValueChange={(v) => {
                const p = (found ?? []).find((f) => keyOf(f.target) === v);
                if (p) choose(p);
              }}
            />
          {/if}
        </Field.Root>
        <Button
          variant="ghost"
          size="touch"
          class="-mt-3 self-start"
          loading={finding}
          onclick={() => find(kind)}
        >
          <Icon name="refresh" size={20} />Look again
        </Button>
      {/if}

      <div class="flex flex-col gap-5 border-t pt-5">
        <Field.Root>
          <Field.Label>Name</Field.Label>
          <Field.Description>How it shows in the till (“Kitchen”, “Counter”).</Field.Description>
          <Input bind:value={name} maxlength={40} autocomplete="off" class="h-12" />
        </Field.Root>

        <Field.Root>
          <Field.Label>Paper width</Field.Label>
          <SegmentedControl
            size="touch"
            block
            value={String(paper)}
            onValueChange={(v) => (paper = Number(v) as PaperWidth)}
            options={[
              { value: '58', label: '58 mm' },
              { value: '80', label: '80 mm' },
            ]}
          />
        </Field.Root>

        <Field.Root>
          <Field.Label>Character set</Field.Label>
          <Field.Description>Change it only if accents or symbols print wrong.</Field.Description>
          <Select
            value={codepage}
            onValueChange={(v) => (codepage = v as CodepageMapping)}
            options={CODEPAGE_MAPPINGS.map((c) => ({ value: c, label: CODEPAGE_LABELS[c] }))}
            class="h-12"
          />
        </Field.Root>

        <Field.Root>
          <Field.Label>{m.print_setup_language_label()}</Field.Label>
          <Field.Description>{m.print_setup_language_description()}</Field.Description>
          <Select
            value={language}
            onValueChange={(v) => (language = v as LunaLocale | typeof DEVICE)}
            options={languageOptions}
            class="h-12"
          />
        </Field.Root>

        <Field.Root orientation="horizontal" class="flex-nowrap items-start justify-between gap-6">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <Field.Label>{m.print_setup_image_label()}</Field.Label>
            <Field.Description>{m.print_setup_image_description()}</Field.Description>
          </div>
          <Switch bind:checked={raster} class="mt-0.5" />
        </Field.Root>
      </div>

      {#if editing}
        <p class="text-sm text-muted-foreground">{describeTarget(editing.target)}</p>
      {/if}
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}

      <Dialog.Footer>
        <Button variant="outline" size="touch" loading={testing} onclick={test}>
          <Icon name="printer" size={20} />Test print
        </Button>
        <Button type="submit" size="touch">{editing ? 'Save' : 'Add printer'}</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
