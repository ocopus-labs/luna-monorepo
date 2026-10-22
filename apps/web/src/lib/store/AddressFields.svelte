<script lang="ts">
  import { Field, Input } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import LocationPicker from './LocationPicker.svelte';

  /**
   * Indian address fields with the map pin (ONL-FR-65): house / street, area
   * (optional), landmark (optional), city, state, 6-digit pincode, and the
   * pin. Errors come from `packages/validation` via the caller.
   */
  export interface AddressDraft {
    line1: string;
    line2: string;
    landmark: string;
    city: string;
    state: string;
    pincode: string;
    pin: { lat: number; lng: number } | null;
  }

  interface Props {
    value: AddressDraft;
    errors?: Partial<Record<keyof AddressDraft, string>>;
    /** Unused since CX3 (the field names its inputs); kept for callers. */
    idPrefix?: string;
    /** CX7: the address sheet has its own centre-pin map; hide this one. */
    showPin?: boolean;
  }

  let { value = $bindable(), errors = {}, showPin = true }: Props = $props();
</script>

<div class="flex flex-col gap-4">
  {#if showPin}
    <LocationPicker value={value.pin} onChange={(at) => (value = { ...value, pin: at })} />
    {#if errors.pin}<p class="-mt-2 text-sm text-destructive" role="alert">{errors.pin}</p>{/if}
  {/if}

  <Field.Root invalid={!!errors.line1} required>
    <Field.Label>{m.store_address_line1()}</Field.Label>
    <!-- No own id: the field gives it one, which is what names it (CX3 fix). -->
    <Input
      bind:value={value.line1}
      autocomplete="address-line1"
      class="h-12 text-base"
    />
    {#if errors.line1}<Field.Error message={errors.line1} />{/if}
  </Field.Root>
  <Field.Root>
    <Field.Label
      >{m.store_address_area()}
      <span class="font-normal text-muted-foreground">{m.store_address_optional()}</span></Field.Label
    >
    <Input bind:value={value.line2} autocomplete="address-line2" class="h-12 text-base" />
  </Field.Root>
  <Field.Root>
    <Field.Label
      >{m.store_address_landmark()}
      <span class="font-normal text-muted-foreground">{m.store_address_optional()}</span></Field.Label
    >
    <Input bind:value={value.landmark} class="h-12 text-base" />
  </Field.Root>
  <div class="grid grid-cols-2 gap-3">
    <Field.Root invalid={!!errors.city} required>
      <Field.Label>{m.store_address_city()}</Field.Label>
      <Input bind:value={value.city} autocomplete="address-level2" class="h-12 text-base" />
      {#if errors.city}<Field.Error message={errors.city} />{/if}
    </Field.Root>
    <Field.Root invalid={!!errors.pincode} required>
      <Field.Label>{m.store_address_pincode()}</Field.Label>
      <Input
        bind:value={value.pincode}
        inputmode="numeric"
        maxlength={6}
        autocomplete="postal-code"
        class="h-12 text-base tabular-nums"
      />
      {#if errors.pincode}<Field.Error message={errors.pincode} />{/if}
    </Field.Root>
  </div>
  <Field.Root invalid={!!errors.state} required>
    <Field.Label>{m.store_address_state()}</Field.Label>
    <Input bind:value={value.state} autocomplete="address-level1" class="h-12 text-base" />
    {#if errors.state}<Field.Error message={errors.state} />{/if}
  </Field.Root>
</div>
