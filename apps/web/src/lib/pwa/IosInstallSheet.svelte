<script lang="ts">
  import { Button, CopyButton, Dialog, Icon, Sheet } from '@ocopus/ui';
  import { MediaQuery } from 'svelte/reactivity';
  import { publicEnv } from '$lib/env';
  import { iosSheet } from './install.svelte';
  import { pwa } from './pwa.svelte';

  /**
   * iOS "Add to Home Screen" (pwa-brief §5.3). A bottom sheet on phones, a
   * dialog on iPad and larger. iOS has no install prompt, so this walks the
   * user through Safari's Share menu. The Home Screen app keeps its own
   * storage, so they sign in again inside it. Opened only from a tap.
   */
  const appName = publicEnv().PUBLIC_APP_NAME;
  const wide = new MediaQuery('min-width: 768px', false);
  const otherBrowser = $derived(pwa.platform === 'ios-other');
  // iPadOS puts Share at the top right.
  const iPad = $derived(
    typeof navigator !== 'undefined' &&
      (/iPad/.test(navigator.userAgent) ||
        (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)),
  );
  const launchUrl = $derived(
    typeof location === 'undefined' ? '/launch' : `${location.origin}/launch`,
  );
</script>

{#snippet badge(n: number)}
  <!-- The list numbers the steps for screen readers; this is the visual. -->
  <span
    aria-hidden="true"
    class="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium tabular-nums"
    >{n}</span
  >
{/snippet}

{#snippet steps()}
  <ol class="flex flex-col divide-y border-y text-sm leading-6">
    {#if otherBrowser}
      <li class="flex items-start gap-3 py-3.5">
        {@render badge(1)}
        <div class="flex min-w-0 flex-1 flex-col gap-2">
          <p>
            Open this page in <span class="font-medium text-foreground">Safari</span> first. Other browsers
            on iPhone and iPad can't add it reliably.
          </p>
          <div class="flex min-w-0 items-center gap-2">
            <span class="min-w-0 truncate text-muted-foreground">{launchUrl}</span>
            <CopyButton
              value={launchUrl}
              label="Copy link"
              size="sm"
              variant="outline"
              class="shrink-0"
            />
          </div>
        </div>
      </li>
    {/if}
    <li class="flex items-start gap-3 py-3.5">
      {@render badge(otherBrowser ? 2 : 1)}
      <p class="min-w-0 flex-1">
        Tap <span class="font-medium text-foreground">Share</span>
        <Icon
          name="share"
          size={16}
          class="mx-0.5 inline-block -translate-y-px text-muted-foreground"
        />
        {iPad ? 'at the top right of Safari.' : 'at the bottom of Safari.'}
        <span class="text-muted-foreground">On iOS 26, tap ••• first, then Share.</span>
      </p>
    </li>
    <li class="flex items-start gap-3 py-3.5">
      {@render badge(otherBrowser ? 3 : 2)}
      <p class="min-w-0 flex-1">
        Scroll and tap <span class="font-medium text-foreground">Add to Home Screen</span>
        <Icon
          name="add-square"
          size={16}
          class="mx-0.5 inline-block -translate-y-px text-muted-foreground"
        />. Keep <span class="font-medium text-foreground">Open as Web App</span> on.
      </p>
    </li>
    <li class="flex items-start gap-3 py-3.5">
      {@render badge(otherBrowser ? 4 : 3)}
      <p class="min-w-0 flex-1">
        Open {appName} from your Home Screen and sign in again. The app keeps its own sign-in.
      </p>
    </li>
  </ol>
{/snippet}

{#if wide.current}
  <Dialog.Root bind:open={iosSheet.open}>
    <Dialog.Content class="max-w-md gap-5" data-testid="ios-install-sheet">
      <Dialog.Header>
        <Dialog.Title>Add {appName} to your Home Screen</Dialog.Title>
        <Dialog.Description>It opens full screen, like an app.</Dialog.Description>
      </Dialog.Header>
      {@render steps()}
      <Dialog.Footer>
        <Button onclick={() => (iosSheet.open = false)}>Done</Button>
      </Dialog.Footer>
    </Dialog.Content>
  </Dialog.Root>
{:else}
  <Sheet.Root bind:open={iosSheet.open}>
    <Sheet.Content side="bottom" class="gap-5 px-5 pt-6" data-testid="ios-install-sheet">
      <Sheet.Header class="pr-10">
        <Sheet.Title>Add {appName} to your Home Screen</Sheet.Title>
        <Sheet.Description>It opens full screen, like an app.</Sheet.Description>
      </Sheet.Header>
      {@render steps()}
      <Button size="lg" class="w-full" onclick={() => (iosSheet.open = false)}>Done</Button>
    </Sheet.Content>
  </Sheet.Root>
{/if}
