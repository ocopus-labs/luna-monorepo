<script lang="ts">
  import {
    MAINTENANCE_RETURN_DELAY_MS,
    dateKey,
    fetchMaintenance,
    formatClockTime,
    formatDate,
    maintenanceOverrun,
    maintenanceProbeDelay,
    maintenanceReturnPath,
  } from '@ocopus/client-core';
  import { Button, Icon } from '@ocopus/ui';
  import { untrack } from 'svelte';
  import { page } from '$app/state';
  import { publicClient } from '$lib/display/public-client';
  import StatusScreen from '$lib/shell/StatusScreen.svelte';
  import type { PageProps } from './$types';

  /**
   * `/maintenance` (public-display-tracking-brief §6.1, D14, D15): what the
   * platform says and when it expects to be back, for customers and staff
   * alike. It checks the public status by itself (10 s, ×1.5 to 60 s, each
   * ± 20 %, and at once on reconnect or when the tab comes back), shows when
   * it last checked, and once maintenance is over returns to where the
   * person was after 3 s. Only ever to a safe same-origin path, else `/`.
   */
  let { data }: PageProps = $props();
  const returnTo = $derived(maintenanceReturnPath(page.url.searchParams.get('returnTo')));
  const client = publicClient();
  const IST = 'Asia/Kolkata';

  let status = $state(untrack(() => data.maintenance));
  let checkedAt = $state<number | null>(untrack(() => data.checkedAt));
  let checking = $state(false);

  const over = $derived(!!status && !status.on);
  const overrun = $derived(maintenanceOverrun(status, checkedAt ?? Date.now()));

  async function check(): Promise<void> {
    if (checking) return;
    checking = true;
    try {
      status = await fetchMaintenance(client);
      checkedAt = Date.now();
    } catch {
      // Still unreachable: keep the last answer and look again later.
    } finally {
      checking = false;
    }
  }

  // The probe loop (D14). Restarted from the first interval after a manual
  // check, so "Check again" never makes the next automatic one come sooner.
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule(): void {
    clearTimeout(timer);
    if (over) return;
    timer = setTimeout(async () => {
      await check();
      attempt += 1;
      schedule();
    }, maintenanceProbeDelay(attempt));
  }
  async function checkNow(): Promise<void> {
    await check();
    attempt = 0;
    schedule();
  }

  $effect(() => {
    untrack(schedule);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void checkNow();
    };
    const onOnline = () => void checkNow();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  });

  // The way back (D15): a 3 s countdown, then a full load of `returnTo`, so
  // the page it returns to starts clean.
  let secondsLeft = $state(MAINTENANCE_RETURN_DELAY_MS / 1000);
  function goBack(): void {
    window.location.assign(returnTo);
  }
  $effect(() => {
    if (!over) return;
    secondsLeft = MAINTENANCE_RETURN_DELAY_MS / 1000;
    const tick = setInterval(() => {
      secondsLeft -= 1;
      if (secondsLeft <= 0) {
        clearInterval(tick);
        goBack();
      }
    }, 1000);
    return () => clearInterval(tick);
  });

  /** "9:30 pm", or "12 Oct 2026, 9:30 pm" when it isn't today in IST. */
  function expectedBack(iso: string): string {
    const time = formatClockTime(iso, { timeZone: IST });
    const sameDay = dateKey(iso, { timeZone: IST }) === dateKey(Date.now(), { timeZone: IST });
    return sameDay ? time : `${formatDate(iso, { timeZone: IST })}, ${time}`;
  }

  const DEFAULT_MESSAGE = 'We’re doing some planned maintenance. Your orders and data are safe.';
</script>

<svelte:head>
  <title>{over ? 'We’re back' : 'We’ll be right back'}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<StatusScreen
  icon={over ? 'check-circle' : 'maintenance'}
  title={over ? 'We’re back' : 'We’ll be right back'}
  message={over ? null : (status?.message ?? DEFAULT_MESSAGE)}
>
  <div class="flex flex-col items-center gap-2">
    <!-- Only state changes are announced: not the ticking countdown or the
         "Last checked" time. -->
    <div aria-live="polite" class="contents">
      {#if over}
        <p class="text-muted-foreground">
          <span class="sr-only">Maintenance is over. Taking you back.</span>
          <span aria-hidden="true"
            >Taking you back in <span class="font-medium text-foreground tabular-nums"
              >{Math.max(secondsLeft, 0)}</span
            >…</span
          >
        </p>
      {:else if overrun}
        <p class="text-sm text-pretty text-foreground">
          Taking a little longer than expected. This page checks by itself.
        </p>
      {:else if status?.until}
        <p class="text-sm text-muted-foreground">
          Expected back around <span class="font-medium text-foreground tabular-nums"
            >{expectedBack(status.until)}</span
          > (IST)
        </p>
      {:else}
        <p class="text-sm text-muted-foreground">This page checks by itself.</p>
      {/if}
    </div>
    {#if checkedAt && !over}
      <p class="text-[0.8125rem] text-muted-foreground tabular-nums" data-testid="last-checked">
        Last checked {formatClockTime(checkedAt, { timeZone: IST, seconds: true })}
      </p>
    {/if}
  </div>
  {#snippet actions()}
    {#if over}
      <Button onclick={goBack}>Continue now</Button>
    {:else}
      <Button variant="outline" loading={checking} onclick={checkNow}
        ><Icon name="refresh" size={16} /> Check again</Button
      >
    {/if}
  {/snippet}
</StatusScreen>
