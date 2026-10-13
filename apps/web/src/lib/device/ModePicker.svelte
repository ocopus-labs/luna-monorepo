<script lang="ts">
  import { APP_MODE_DESCRIPTIONS, APP_MODE_LABELS, type AppMode } from '@ocopus/domain/browser';
  import { Icon, RadioGroup, type IconName, type RadioOption } from '@ocopus/ui';

  /**
   * The device mode choice (NAT-04): one radio card per mode this device may
   * open as, with what it opens. Used right after pairing, on a personal
   * phone's first start, and in Account › This device. A mode only changes
   * where the app opens; the role still decides what the person can do.
   */
  interface Props {
    modes: readonly AppMode[];
    value: AppMode | null;
    onValueChange: (mode: AppMode) => void;
    disabled?: boolean;
    'aria-labelledby'?: string;
    'aria-describedby'?: string;
  }

  let {
    modes,
    value,
    onValueChange,
    disabled = false,
    'aria-labelledby': labelledBy,
    'aria-describedby': describedBy,
  }: Props = $props();

  const ICONS: Record<AppMode, IconName> = {
    counter: 'pos',
    captain: 'tables',
    kitchen: 'kitchen',
    owner: 'home',
  };

  const options = $derived<RadioOption[]>(
    modes.map((m) => ({
      value: m,
      label: APP_MODE_LABELS[m],
      description: APP_MODE_DESCRIPTIONS[m],
    })),
  );
</script>

<RadioGroup
  variant="card"
  name="device-mode"
  {options}
  value={value ?? ''}
  {disabled}
  aria-labelledby={labelledBy}
  aria-describedby={describedBy}
  onValueChange={(v) => onValueChange(v as AppMode)}
>
  {#snippet trailing(option)}
    <Icon
      name={ICONS[option.value as AppMode]}
      size={24}
      variant="duotone"
      class="shrink-0 text-muted-foreground group-data-[state=checked]/radio:text-primary"
    />
  {/snippet}
</RadioGroup>
