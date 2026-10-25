<script lang="ts">
  import {
    CODEPAGE_MAPPINGS,
    LABEL_PRESET_IDS,
    LABEL_PRESETS,
    describeTarget,
    parseLanAddress,
    type CodepageMapping,
    type ConfiguredPrinter,
    type DiscoveredPrinter,
    type LabelDpi,
    type LabelPresetId,
    type PrinterProtocol,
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
  import { TRANSPORT_ICONS, offeredTransports } from './setup';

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

  /** How a printer is connected, in the UI language (Bluetooth and USB stay as they are). */
  function transportLabel(t: PrinterTransport): string {
    switch (t) {
      case 'lan':
        return m.print_dialog_transport_network();
      case 'system':
        return m.print_dialog_transport_installed();
      case 'bluetooth':
        return 'Bluetooth';
      case 'usb':
        return 'USB';
      default:
        return m.print_dialog_transport_builtin();
    }
  }

  let kind = $state<PrinterTransport>('lan');
  let name = $state('');
  let host = $state('');
  let port = $state('9100');
  let picked = $state('');
  let paper = $state<PaperWidth>(80);
  let raster = $state(false);
  let codepage = $state<CodepageMapping>('epson');
  /** RX-14: receipts and tickets (ESC/POS) or price tags (TSPL / ZPL). */
  let protocol = $state<PrinterProtocol>('escpos');
  let labelPreset = $state<LabelPresetId>('50x25');
  let labelDpi = $state<LabelDpi>(203);
  const isLabel = $derived(protocol !== 'escpos');
  const presetOptions = LABEL_PRESET_IDS.map((id) => ({
    value: id,
    label: m.print_dialog_label_size({
      width: String(LABEL_PRESETS[id].widthMm),
      height: String(LABEL_PRESETS[id].heightMm),
    }),
  }));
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
    protocol = p?.protocol ?? 'escpos';
    labelPreset = p?.label?.preset ?? '50x25';
    labelDpi = p?.label?.dpi ?? 203;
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
        ? `${p.detail ?? ''} · ${m.print_dialog_asks_access()}`.replace(/^ · /, '')
        : (p.detail ?? undefined),
    })),
  );

  /** The printer the form describes, or a sentence saying what's missing. */
  function targetOf(): PrinterTarget | string {
    if (kind === 'lan') {
      return parseLanAddress(host, port) ?? m.print_dialog_err_lan();
    }
    if (kind === 'sunmi' || kind === 'imin') return { transport: kind };
    const listed = (found ?? []).find((p) => keyOf(p.target) === picked)?.target;
    if (listed) return listed;
    if (editing && keyOf(editing.target) === picked) return editing.target;
    return kind === 'bluetooth'
      ? m.print_dialog_err_paired()
      : kind === 'system'
        ? m.print_dialog_err_printer()
        : m.print_dialog_err_usb();
  }

  function draft(): ConfiguredPrinter | string {
    const target = targetOf();
    if (typeof target === 'string') return target;
    return {
      id: editing?.id ?? crypto.randomUUID(),
      name:
        name.trim().slice(0, 40) ||
        m.print_dialog_default_name({ transport: transportLabel(kind) }),
      target,
      paperWidth: paper,
      mode: raster ? 'raster' : 'text',
      ...(codepage !== 'epson' && { codepageMapping: codepage }),
      ...(language !== DEVICE && { language }),
      ...(protocol !== 'escpos' && {
        protocol,
        label: { preset: labelPreset, dpi: labelDpi },
      }),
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
        error = m.print_dialog_err_usb_denied();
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
      error = m.print_dialog_err_usb_denied();
      return;
    }
    onSave(p);
  }

  // Brand and model names stay as they are; only the two descriptive ones are words.
  const CODEPAGE_LABELS: Record<CodepageMapping, string | (() => string)> = {
    epson: m.print_dialog_codepage_epson,
    xprinter: 'Xprinter',
    sunmi: 'Sunmi',
    'pos-5890': 'POS-5890 / Goojprt',
    'pos-8360': 'POS-8360',
    bixolon: 'Bixolon',
    citizen: 'Citizen',
    star: m.print_dialog_codepage_star,
    hp: 'HP',
    mpt: 'MPT',
    youku: 'Youku',
  };
  const codepageLabel = (c: CodepageMapping): string => {
    const label = CODEPAGE_LABELS[c];
    return typeof label === 'function' ? label() : label;
  };
</script>

<Dialog.Root {open} {onOpenChange}>
  <Dialog.Content class="max-w-lg">
    <Dialog.Header>
      <Dialog.Title
        >{editing ? m.print_dialog_edit_title() : m.print_dialog_add_title()}</Dialog.Title
      >
      <Dialog.Description>{m.print_dialog_desc()}</Dialog.Description>
    </Dialog.Header>

    <form class="flex flex-col gap-6" onsubmit={save} novalidate>
      {#if offered.length > 1}
        <Field.Root>
          <Field.Label>{m.print_dialog_connected_by()}</Field.Label>
          <SegmentedControl
            size="touch"
            block
            value={kind}
            onValueChange={switchKind}
            options={offered.map((t) => ({
              value: t,
              label: transportLabel(t),
              icon: TRANSPORT_ICONS[t],
            }))}
          />
        </Field.Root>
      {/if}

      {#if kind === 'lan'}
        <div class="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-3">
          <Field.Root required>
            <Field.Label>{m.print_dialog_ip()}</Field.Label>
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
            <Field.Label>{m.print_dialog_port()}</Field.Label>
            <Input bind:value={port} inputmode="numeric" autocomplete="off" class="h-12" />
          </Field.Root>
        </div>
        <p class="-mt-3 text-sm text-pretty text-muted-foreground">
          {m.print_dialog_lan_help()}
        </p>
      {:else if kind === 'sunmi'}
        <div class="flex items-start gap-3">
          <Icon name="printer" class="mt-0.5 shrink-0 text-muted-foreground" />
          <p class="text-sm text-pretty text-muted-foreground">
            {m.print_dialog_sunmi()}
          </p>
        </div>
      {:else if needsBluetoothPermission}
        <div class="flex flex-col items-start gap-3">
          <p class="text-sm text-pretty text-muted-foreground">
            {m.print_dialog_bt_perm()}
          </p>
          <Button variant="outline" size="touch" onclick={allowBluetooth}>
            <Icon name="bluetooth" size={20} />{m.print_dialog_allow_nearby()}
          </Button>
        </div>
      {:else}
        <Field.Root required>
          <Field.Label
            >{kind === 'bluetooth'
              ? m.print_dialog_paired()
              : kind === 'system'
                ? m.print_dialog_windows()
                : m.print_dialog_usb()}</Field.Label
          >
          <Field.Description>
            {kind === 'bluetooth'
              ? m.print_dialog_bt_hint()
              : kind === 'system'
                ? m.print_dialog_windows_hint()
                : m.print_dialog_usb_hint()}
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
                ? m.print_dialog_none_bt()
                : kind === 'system'
                  ? m.print_dialog_none_windows()
                  : m.print_dialog_none_usb()}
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
          <Icon name="refresh" size={20} />{m.print_dialog_look_again()}
        </Button>
      {/if}

      <div class="flex flex-col gap-5 border-t pt-5">
        <Field.Root>
          <Field.Label>{m.common_name()}</Field.Label>
          <Field.Description>{m.print_dialog_name_hint()}</Field.Description>
          <Input bind:value={name} maxlength={40} autocomplete="off" class="h-12" />
        </Field.Root>

        <Field.Root>
          <Field.Label>{m.print_dialog_prints()}</Field.Label>
          <Field.Description>{m.print_dialog_prints_hint()}</Field.Description>
          <Select
            value={protocol}
            onValueChange={(v) => (protocol = v as PrinterProtocol)}
            options={[
              { value: 'escpos', label: m.print_dialog_prints_receipts() },
              { value: 'tspl', label: m.print_dialog_prints_tspl() },
              { value: 'zpl', label: m.print_dialog_prints_zpl() },
            ]}
            class="h-12"
          />
        </Field.Root>

        {#if isLabel}
          <Field.Root>
            <Field.Label>{m.print_dialog_label_roll()}</Field.Label>
            <Select
              value={labelPreset}
              onValueChange={(v) => (labelPreset = v as LabelPresetId)}
              options={presetOptions}
              class="h-12"
            />
          </Field.Root>
          <Field.Root>
            <Field.Label>{m.print_dialog_label_dpi()}</Field.Label>
            <Field.Description>{m.print_dialog_label_dpi_hint()}</Field.Description>
            <SegmentedControl
              size="touch"
              block
              value={String(labelDpi)}
              onValueChange={(v) => (labelDpi = Number(v) as LabelDpi)}
              options={[
                { value: '203', label: m.print_dialog_dpi({ dpi: '203' }) },
                { value: '300', label: m.print_dialog_dpi({ dpi: '300' }) },
              ]}
            />
          </Field.Root>
        {:else}
          <Field.Root>
            <Field.Label>{m.print_dialog_paper()}</Field.Label>
            <SegmentedControl
              size="touch"
              block
              value={String(paper)}
              onValueChange={(v) => (paper = Number(v) as PaperWidth)}
              options={[
                { value: '58', label: m.print_dialog_mm({ width: 58 }) },
                { value: '80', label: m.print_dialog_mm({ width: 80 }) },
              ]}
            />
          </Field.Root>

          <Field.Root>
            <Field.Label>{m.print_dialog_charset()}</Field.Label>
            <Field.Description>{m.print_dialog_charset_hint()}</Field.Description>
            <Select
              value={codepage}
              onValueChange={(v) => (codepage = v as CodepageMapping)}
              options={CODEPAGE_MAPPINGS.map((c) => ({ value: c, label: codepageLabel(c) }))}
              class="h-12"
            />
          </Field.Root>
        {/if}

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

        {#if !isLabel}
          <Field.Root
            orientation="horizontal"
            class="flex-nowrap items-start justify-between gap-6"
          >
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <Field.Label>{m.print_setup_image_label()}</Field.Label>
              <Field.Description>{m.print_setup_image_description()}</Field.Description>
            </div>
            <Switch bind:checked={raster} class="mt-0.5" />
          </Field.Root>
        {/if}
      </div>

      {#if editing}
        <p class="text-sm text-muted-foreground">{describeTarget(editing.target)}</p>
      {/if}
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}

      <Dialog.Footer>
        <Button variant="outline" size="touch" loading={testing} onclick={test}>
          <Icon name="printer" size={20} />{m.print_dialog_test()}
        </Button>
        <Button type="submit" size="touch"
          >{editing ? m.common_save() : m.print_dialog_add_printer()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
