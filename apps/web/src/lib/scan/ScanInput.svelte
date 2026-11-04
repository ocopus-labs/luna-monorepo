<script lang="ts">
  import { Field, IconButton, Input } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { badCheckDigit } from './barcode-check';
  import CameraScanSheet from './CameraScanSheet.svelte';

  /**
   * A barcode field with a camera button beside it (scan to add): the camera
   * fills the field, and so does a USB/Bluetooth scanner typing into it. A
   * code shaped like an EAN-13, UPC-A or EAN-8 with a wrong check digit gets
   * a warning only: shops print their own codes too. Sits inside the
   * caller's `Field.Root`, which keeps the label and any error.
   */
  interface Props {
    value: string;
    /** The field's name for the camera button ("Scan barcode"). */
    scanLabel?: string;
    disabled?: boolean;
    maxlength?: number;
    class?: string;
    /** After a camera read or leaving the field (the caller checks who has it). */
    onCommit?: (code: string) => void;
  }

  let {
    value = $bindable(''),
    scanLabel,
    disabled = false,
    maxlength = 100,
    class: className,
    onCommit,
  }: Props = $props();

  let open = $state(false);
  const wrongDigit = $derived(badCheckDigit(value));
  const kindName = $derived(
    wrongDigit === 'ean13'
      ? 'EAN-13'
      : wrongDigit === 'upca'
        ? 'UPC-A'
        : wrongDigit === 'ean8'
          ? 'EAN-8'
          : '',
  );
</script>

<div class="flex items-center gap-2">
  <Input
    bind:value
    {maxlength}
    {disabled}
    autocomplete="off"
    spellcheck={false}
    class={['font-mono tabular-nums', className].filter(Boolean).join(' ')}
    onblur={() => onCommit?.(value.trim())}
  />
  {#if !disabled}
    <IconButton
      label={scanLabel ?? m.catalog_scan_field_open()}
      icon="barcode"
      variant="outline"
      class="shrink-0"
      onclick={() => (open = true)}
      data-scan-field-open
    />
  {/if}
</div>
{#if wrongDigit}
  <Field.Description class="text-warning-soft-foreground">
    {m.catalog_scan_check_digit_warning({ kind: kindName })}
  </Field.Description>
{/if}

{#if !disabled}
  <CameraScanSheet
    {open}
    title={scanLabel ?? m.catalog_scan_field_open()}
    description={m.catalog_scan_field_body()}
    manualEntry
    onOpenChange={(o) => (open = o)}
    onCode={(code) => {
      value = code;
      onCommit?.(code);
    }}
  />
{/if}
