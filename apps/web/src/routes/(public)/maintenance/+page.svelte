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
  import { m } from '@ocopus/i18n/messages';
  import { publicClient } from '$lib/display/public-client';
  import StatusScreen from '$lib/shell/StatusScreen.svelte';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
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

</script>

<svelte:head>
  <title>{over ? m.pwa_maintenance_back() : m.pwa_maintenance_right_back()}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<StatusScreen
  icon={over ? 'check-circle' : 'maintenance'}
  title={over ? m.pwa_maintenance_back() : m.pwa_maintenance_right_back()}
  message={over ? null : (status?.message ?? m.pwa_maintenance_default())}
>
  <div class="flex flex-col items-center gap-2">
    <!-- Only state changes are announced: not the ticking countdown or the
         "Last checked" time. -->
    <div aria-live="polite" class="contents">
      {#if over}
        <p class="text-muted-foreground">
          <span class="sr-only">{m.pwa_maintenance_over_sr()}</span>
          <span aria-hidden="true"
            ><RichText text={m.pwa_maintenance_taking_back({ seconds: slot('seconds') })}
              >{#snippet part()}<span class="font-medium text-foreground tabular-nums"
                  >{Math.max(secondsLeft, 0)}</span
                >{/snippet}</RichText
            ></span
          >
        </p>
      {:else if overrun}
        <p class="text-sm text-pretty text-foreground">
          {m.pwa_maintenance_overrun()}
        </p>
      {:else if status?.until}
        {@const until = status.until}
        <p class="text-sm text-muted-foreground">
          <RichText text={m.pwa_maintenance_expected({ time: slot('time') })}
            >{#snippet part()}<span class="font-medium text-foreground tabular-nums"
                >{expectedBack(until)}</span
              >{/snippet}</RichText
          >
        </p>
      {:else}
        <p class="text-sm text-muted-foreground">{m.pwa_maintenance_checks()}</p>
      {/if}
    </div>
    {#if checkedAt && !over}
      <p class="text-[0.8125rem] text-muted-foreground tabular-nums" data-testid="last-checked">
        {m.pwa_maintenance_last_checked({
          time: formatClockTime(checkedAt, { timeZone: IST, seconds: true }),
        })}
      </p>
    {/if}
  </div>
  {#snippet actions()}
    {#if over}
      <Button onclick={goBack}>{m.pwa_maintenance_continue()}</Button>
    {:else}
      <Button variant="outline" loading={checking} onclick={checkNow}
        ><Icon name="refresh" size={16} /> {m.pwa_maintenance_check_again()}</Button
      >
    {/if}
  {/snippet}
</StatusScreen>
