<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon, PageHeader } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { settingsWorkspace } from '$lib/settings/context.svelte';

  /**
   * CQ-22 (R-15): Settings › Printers. Printers are set up on the device
   * that prints (Account › This device › Printers), never per business: a
   * browser tab can't reach a thermal printer, the Luna app on the counter
   * tablet or PC can. This page says so and links to the three places that
   * matter, so an owner looking under Settings isn't left guessing.
   */
  const env = publicEnv();
  const ws = settingsWorkspace();
  const canPair = $derived(ws.access.sections.devices.read);
  const canRoute = $derived(ws.access.sections['kitchen-stations'].read);
</script>

<svelte:head
  ><title
    >{m.settings_head({ section: m.settings_rail_printers(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<div class="flex flex-col gap-10">
  <PageHeader title={m.settings_rail_printers()} description={m.settings_printers_lead()} />

  <ol class="flex max-w-2xl flex-col divide-y divide-border/70 border-y border-border/70">
    <li class="flex flex-col gap-3 py-5 sm:flex-row sm:items-start sm:justify-between">
      <div class="flex min-w-0 flex-col gap-1">
        <h2 class="text-base font-semibold text-foreground">{m.settings_printers_app_title()}</h2>
        <p class="text-sm text-muted-foreground">{m.settings_printers_app_body()}</p>
      </div>
      {#if canPair}
        <Button href="{ws.base}/devices" variant="outline" class="shrink-0" data-printers-devices>
          {m.settings_printers_app_action()}<Icon name="arrow-right" size={16} />
        </Button>
      {/if}
    </li>
    <li class="flex flex-col gap-3 py-5 sm:flex-row sm:items-start sm:justify-between">
      <div class="flex min-w-0 flex-col gap-1">
        <h2 class="text-base font-semibold text-foreground">
          {m.settings_printers_device_title()}
        </h2>
        <p class="text-sm text-muted-foreground">{m.settings_printers_device_body()}</p>
      </div>
      <Button href="/device/printers" variant="outline" class="shrink-0" data-printers-device>
        {m.settings_printers_device_action()}<Icon name="arrow-right" size={16} />
      </Button>
    </li>
    {#if canRoute}
      <li class="flex flex-col gap-3 py-5 sm:flex-row sm:items-start sm:justify-between">
        <div class="flex min-w-0 flex-col gap-1">
          <h2 class="text-base font-semibold text-foreground">
            {m.settings_printers_route_title()}
          </h2>
          <p class="text-sm text-muted-foreground">{m.settings_printers_route_body()}</p>
        </div>
        <Button href="{ws.base}/kitchen-stations" variant="outline" class="shrink-0">
          {m.settings_printers_route_action()}<Icon name="arrow-right" size={16} />
        </Button>
      </li>
    {/if}
  </ol>
</div>
