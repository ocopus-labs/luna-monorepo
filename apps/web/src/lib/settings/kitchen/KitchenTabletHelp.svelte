<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { CopyButton, Icon } from '@ocopus/ui';

  /**
   * "Set up a kitchen tablet" (pwa-brief §4.6, PWA-08): static guidance for
   * keeping the kitchen display on screen. The display already keeps the
   * screen awake and reloads itself once a day; the device does the rest.
   */
  let { launchUrl }: { launchUrl: string } = $props();
</script>

<details class="group mt-8 max-w-2xl border-y text-sm" data-testid="kitchen-tablet-help">
  <summary
    class="flex cursor-pointer list-none items-center justify-between gap-4 rounded-sm py-3.5 font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden"
  >
    {m.settings_kds_tablet_title()}
    <Icon
      name="chevron-down"
      size={16}
      class="text-muted-foreground transition-transform group-open:rotate-180"
    />
  </summary>
  <div class="flex flex-col gap-3 pb-4 leading-6 text-muted-foreground">
    <p>{m.settings_kds_tablet_intro()}</p>
    <dl class="flex flex-col gap-3">
      <div>
        <!-- i18n-ignore-start -->
        <dt class="font-medium text-foreground">Android</dt>
        <!-- i18n-ignore-end -->
        <dd>{m.settings_kds_tablet_android()}</dd>
      </div>
      <div>
        <!-- i18n-ignore-start -->
        <dt class="font-medium text-foreground">iPad</dt>
        <!-- i18n-ignore-end -->
        <dd>{m.settings_kds_tablet_ipad()}</dd>
      </div>
      <div>
        <dt class="font-medium text-foreground">{m.settings_kds_tablet_kiosk_title()}</dt>
        <dd class="flex flex-col gap-2">
          <span>{m.settings_kds_tablet_kiosk()}</span>
          <span class="flex min-w-0 items-center gap-2">
            <span class="min-w-0 font-medium break-all text-foreground">{launchUrl}</span>
            <CopyButton
              value={launchUrl}
              label={m.settings_kds_copy_link()}
              size="sm"
              variant="outline"
              class="shrink-0"
            />
          </span>
        </dd>
      </div>
    </dl>
  </div>
</details>
