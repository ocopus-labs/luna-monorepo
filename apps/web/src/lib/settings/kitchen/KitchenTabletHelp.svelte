<script lang="ts">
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
    Set up a kitchen tablet
    <Icon
      name="chevron-down"
      size={16}
      class="text-muted-foreground transition-transform group-open:rotate-180"
    />
  </summary>
  <div class="flex flex-col gap-3 pb-4 leading-6 text-muted-foreground">
    <p>
      The kitchen display keeps the screen awake while it is open and reloads itself once a day at
      04:00. To keep it in front all shift:
    </p>
    <dl class="flex flex-col gap-3">
      <div>
        <dt class="font-medium text-foreground">Android</dt>
        <dd>
          Install the app, open the kitchen display, then turn on screen pinning (Settings ›
          Security › App pinning). Set Display › Screen timeout to the longest option.
        </dd>
      </div>
      <div>
        <dt class="font-medium text-foreground">iPad</dt>
        <dd>
          Add it to the Home Screen from Safari, open it from there, then use Guided Access
          (Settings › Accessibility › Guided Access).
        </dd>
      </div>
      <div>
        <dt class="font-medium text-foreground">ChromeOS or Windows</dt>
        <dd class="flex flex-col gap-2">
          <span>Use your device management's kiosk mode and point it at this address:</span>
          <span class="flex min-w-0 items-center gap-2">
            <span class="min-w-0 font-medium break-all text-foreground">{launchUrl}</span>
            <CopyButton
              value={launchUrl}
              label="Copy link"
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
