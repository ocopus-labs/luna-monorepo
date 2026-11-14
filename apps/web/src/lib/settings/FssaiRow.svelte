<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Input, SettingRow } from '@ocopus/ui';

  /**
   * CQ-16: the FSSAI licence or registration number in Settings › General ›
   * Identity (food businesses only). It prints as "FSSAI Lic. No." on every
   * bill (FSSAI order of 8 June 2021). The server checks the 14 digits; the
   * page shows `error` from the same rule before saving. Read-only callers
   * see the value as text.
   */
  let {
    value = $bindable(''),
    error,
    editable,
  }: { value?: string; error?: string; editable: boolean } = $props();
</script>

{#if editable}
  <SettingRow
    label={m.settings_general_fssai()}
    description={m.settings_general_fssai_hint()}
    {error}
  >
    {#snippet control()}
      <Input
        bind:value
        inputmode="numeric"
        autocomplete="off"
        maxlength={20}
        class="w-56 tabular-nums"
        data-testid="settings-fssai"
      />
    {/snippet}
  </SettingRow>
{:else}
  <SettingRow label={m.settings_general_fssai()}>
    {#snippet control()}
      <span
        class={[
          'block text-right text-sm tabular-nums',
          value ? 'text-foreground' : 'text-muted-foreground',
        ]}
        data-testid="settings-fssai-value">{value || m.settings_not_set()}</span
      >
    {/snippet}
  </SettingRow>
{/if}
