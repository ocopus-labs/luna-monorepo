<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    browserStorage,
    dismissAnnouncement,
    fetchActiveAnnouncements,
    fetchMaintenance,
    maintenanceProbeDelay,
    maintenanceUrl,
    pickShellNotice,
    plannedMaintenance,
    plannedWindowLabel,
    platformNoticeKeys,
    readDismissedPlanned,
    rememberDismissedPlanned,
    returnToFromUrl,
    type MaintenanceStatus,
    type ShellNotice,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Button, Icon, IconButton, cn } from '@ocopus/ui';
  import { untrack } from 'svelte';
  import { browser } from '$app/environment';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * The tenant shell's one notice slot (public-display-tracking-brief §6.4,
   * D17; platform admin phase C announcements). Shows a planned-maintenance
   * window (staff only; never on customer pages or the board) or else the
   * newest platform announcement for this user, one at a time, quiet and
   * dismissible. A labelled region, not a live alert: it shouldn't interrupt.
   *
   * It also watches the maintenance status (60 s ± 20 % while the tab is
   * visible), so a long-lived page with a live socket (KDS, POS) moves to
   * `/maintenance` when it starts instead of waiting for its next API call.
   */
  interface Props {
    /** False for a super admin's own session: they pass maintenance (D17). */
    watchMaintenance: boolean;
    /** False on a full-screen work surface (the till): watch only, no banner. */
    display?: boolean;
    /** What the layout's server load read, so the notice paints with the page. */
    initial?: MaintenanceStatus | null;
  }
  let { watchMaintenance, display = true, initial = null }: Props = $props();

  const client = browserStaffClient();
  // Read once: the query owns the status after the first paint.
  const seed = untrack(() => initial);
  const storage = browser ? browserStorage() : null;

  const announcements = createQuery(() => ({
    queryKey: platformNoticeKeys.announcements(),
    queryFn: () => fetchActiveAnnouncements(client),
    enabled: browser && display,
    staleTime: 5 * 60_000,
    refetchInterval: 15 * 60_000,
    retry: false,
  }));
  const maintenance = createQuery(() => ({
    queryKey: platformNoticeKeys.maintenance(),
    queryFn: () => fetchMaintenance(client),
    enabled: browser,
    ...(seed ? { initialData: seed, initialDataUpdatedAt: Date.now() } : {}),
    staleTime: 30_000,
    // MAINTENANCE_MAX_PROBE_MS ± 20 %, so every tab doesn't ask in the same second.
    refetchInterval: () => maintenanceProbeDelay(99),
    refetchOnWindowFocus: true,
    retry: false,
  }));

  $effect(() => {
    if (!watchMaintenance || !maintenance.data?.on) return;
    const here = new URL(window.location.href);
    window.location.assign(maintenanceUrl(returnToFromUrl(here)));
  });

  let dismissed = $state(new Set<string>(storage ? readDismissedPlanned(storage) : []));
  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 60_000);
    return () => clearInterval(t);
  });

  const notice: ShellNotice | null = $derived(
    pickShellNotice({
      planned: plannedMaintenance(maintenance.data, now),
      announcements: announcements.data,
      dismissed,
    }),
  );

  function dismiss(n: ShellNotice): void {
    dismissed = new Set([...dismissed, n.key]);
    // The button leaves with the notice: keep keyboard focus in the page.
    document.getElementById('main')?.focus();
    if (n.kind === 'maintenance') {
      if (storage) rememberDismissedPlanned(storage, n.key);
    } else {
      // Recorded per user on the server; a failure only means it shows again later.
      void dismissAnnouncement(client, n.announcement.id).catch(() => undefined);
    }
  }

  /** A title as the first sentence: a full stop unless it already ends in one. */
  const sentence = (t: string) => (/[.!?]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`);

  // CQ-19 (A-28): on a phone the notice is one line (its first sentence,
  // cut with an ellipsis) until "Details" opens it; the rest stays in the
  // accessibility tree either way, so a screen reader always hears all of it.
  let expanded = $state(false);

  const toneClass = {
    neutral: 'border-border bg-muted/50 text-foreground',
    warning: 'border-warning/40 bg-warning-soft text-warning-soft-foreground',
    destructive: 'border-destructive/30 bg-destructive-soft text-destructive-soft-foreground',
  } as const;
</script>

{#if display && notice}
  <section
    aria-label={notice.kind === 'maintenance'
      ? m.shell_notice_maintenance_label()
      : m.shell_notice_announcement_label()}
    data-notice={notice.kind}
    class={cn(
      'flex items-start gap-3 border-b py-1.5 pr-2 pl-4 text-sm max-sm:gap-2 max-sm:py-0.5 sm:pl-8 lg:pl-12',
      notice.kind === 'maintenance' ? toneClass.warning : toneClass[notice.tone],
    )}
  >
    <Icon
      name={notice.kind === 'maintenance' ? 'time' : notice.tone === 'neutral' ? 'info' : 'warning'}
      size={16}
      class={cn(
        'mt-2.5 shrink-0',
        notice.kind === 'announcement' && notice.tone === 'neutral' && 'text-muted-foreground',
      )}
    />
    <p class={cn('min-w-0 flex-1 py-2 text-pretty', !expanded && 'max-sm:truncate')}>
      {#if notice.kind === 'maintenance'}
        <span class="font-medium"
          >{m.shell_notice_maintenance({ window: plannedWindowLabel(notice.planned, now) })}</span
        >
        <span class={cn(!expanded && 'max-sm:sr-only')}>{m.shell_notice_maintenance_body()}</span>
      {:else}
        <span class="font-medium">{sentence(notice.announcement.title)}</span>
        <span
          class={cn(
            notice.tone === 'neutral' && 'text-muted-foreground',
            !expanded && 'max-sm:sr-only',
          )}>{notice.announcement.content}</span
        >
      {/if}
    </p>
    <Button
      variant="link"
      size="sm"
      class="shrink-0 px-1 text-current sm:hidden"
      aria-expanded={expanded}
      data-notice-details
      onclick={() => (expanded = !expanded)}
      >{expanded ? m.shell_notice_details_hide() : m.shell_notice_details()}</Button
    >
    <IconButton
      label={notice.kind === 'maintenance'
        ? m.shell_notice_dismiss_maintenance()
        : m.shell_notice_dismiss_announcement()}
      icon="close"
      size="sm"
      class="shrink-0"
      onclick={() => dismiss(notice)}
    />
  </section>
{/if}
