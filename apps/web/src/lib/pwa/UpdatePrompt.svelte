<script lang="ts">
  import { untrack } from 'svelte';
  import { toast } from '@ocopus/ui';
  import { page, updated } from '$app/state';
  import { pwa } from './pwa.svelte';
  import { updateDeferred } from './update-guard.svelte';
  import {
    UPDATE_COPY,
    isKioskPath,
    shouldAutoApply,
    snoozeOver,
    updateView,
    type UpdateView,
  } from './update-prompt';

  /**
   * The update toast (pwa-brief §5.2, PWA-09). One persistent toast, at the
   * top so it never covers the POS bill panel or a wizard's primary button
   * (QA ONB-8). The new version applies only on a tap; on the till "Reload
   * when done" waits for the sale. Kiosk surfaces never see it:
   * `useKioskReload` applies at its own moment.
   */
  let pendingApply = $state(false);
  let snoozedAt = $state<number | null>(null);
  let waitingForNetwork = $state(false);

  const view = $derived(
    updateView({
      state: pwa.state,
      updatedElsewhere: pwa.updatedElsewhere,
      kiosk: isKioskPath(page.url.pathname),
      deferred: updateDeferred(),
      pendingApply,
      snoozed: snoozedAt !== null,
    }),
  );

  // A deploy SvelteKit noticed (`updated`, polled every 30 min app-wide)
  // means a new worker is there to fetch.
  $effect(() => {
    if (updated.current) void pwa.checkForUpdate(true);
  });

  // "Later" runs out when the page is shown again after 2 h.
  $effect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && snoozeOver(snoozedAt, Date.now())) {
        snoozedAt = null;
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  });

  function apply() {
    if (!navigator.onLine) {
      waitingForNetwork = true;
      toast.info(UPDATE_COPY.offline.title, { description: UPDATE_COPY.offline.description });
      return;
    }
    if (view === 'elsewhere' || pwa.updatedElsewhere) location.reload();
    else pwa.applyUpdate();
  }

  $effect(() => {
    if (!waitingForNetwork) return;
    const online = () => {
      waitingForNetwork = false;
      apply();
    };
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  });

  // The tap was the consent: once the sale clears, switch without asking again.
  $effect(() => {
    if (shouldAutoApply({ state: pwa.state, pendingApply, deferred: updateDeferred() })) {
      pendingApply = false;
      apply();
    }
  });

  let shown: { view: UpdateView; id: number } | null = null;
  $effect(() => {
    const next = view;
    untrack(() => {
      if (shown?.view === next) return;
      if (shown) toast.dismiss(shown.id);
      shown = next ? { view: next, id: show(next) } : null;
    });
  });
  $effect(() => () => {
    if (shown) toast.dismiss(shown.id);
  });

  function show(v: UpdateView): number {
    const copy = UPDATE_COPY[v];
    return toast.info(copy.title, {
      description: copy.description,
      duration: 0,
      placement: 'top',
      dismissLabel: 'Later',
      onDismiss: () => {
        shown = null;
        snoozedAt = Date.now();
        if (v === 'elsewhere') pwa.updatedElsewhere = false;
      },
      action: {
        label: copy.action,
        style: 'button',
        onClick: () => {
          shown = null;
          if (v === 'deferred') pendingApply = true;
          else apply();
        },
      },
    });
  }
</script>
