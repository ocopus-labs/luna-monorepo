<script lang="ts">
  import SettingRow from '../../src/page/SettingRow.svelte';
  import SettingsGroup from '../../src/page/SettingsGroup.svelte';
  import Switch from '../../src/switch/Switch.svelte';
</script>

<SettingsGroup id="pin" title="PIN" description="Unlocks this device.">
  {#snippet aside()}<span data-testid="aside">Set</span>{/snippet}
  <SettingRow label="Ask for the PIN">
    {#snippet control()}<Switch checked />{/snippet}
  </SettingRow>
</SettingsGroup>
