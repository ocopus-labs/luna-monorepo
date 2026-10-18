<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { readStored, STORAGE_KEYS, browserStorage } from '@ocopus/client-core';
  import { Alert, Button } from '@ocopus/ui';
  import { browser } from '$app/environment';
  import { publicEnv } from '$lib/env';
  import {
    currentInstallAction,
    dismissHint,
    hintDismissed,
    hintEligible,
    startInstall,
  } from './install.svelte';

  /**
   * The one-time install hint (pwa-brief §5.1, D-A6): an inline note on a
   * staff surface's home from the third staff session on this device. Never
   * a modal, never on kiosk boards, never over an open sale (`suppress`).
   * Dismissed for good on this device; the menu item stays.
   */
  interface Props {
    /** Hide it for now (a sale is open on the till). */
    suppress?: boolean;
    /** `touch` on the POS (48 px targets). */
    size?: 'sm' | 'touch';
    class?: string;
  }
  let { suppress = false, size = 'sm', class: className }: Props = $props();

  const appName = publicEnv().PUBLIC_APP_NAME;
  const sessions = browser
    ? (readStored<number>(browserStorage(), STORAGE_KEYS.staffSessions) ?? 0)
    : 0;
  let dismissed = $state(browser ? hintDismissed() : true);
  const action = $derived(currentInstallAction());
  const visible = $derived(!suppress && hintEligible({ sessions, dismissed, action }));

  function close() {
    dismissHint();
    dismissed = true;
  }

  async function install() {
    close();
    await startInstall();
  }
</script>

{#if visible}
  <Alert tone="info" title={m.pwa_hint_title({ app: appName })} class={className} role="none">
    {m.pwa_hint_body()}
    {#snippet actions()}
      <Button {size} onclick={install}
        >{action === 'ios-sheet' ? m.pwa_hint_how() : m.pwa_hint_install()}</Button
      >
      <Button {size} variant="ghost" onclick={close}>{m.pwa_hint_not_now()}</Button>
    {/snippet}
  </Alert>
{/if}
