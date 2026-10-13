<script lang="ts">
  import type { NativePushStatus } from '@ocopus/client-core';
  import { Button, Icon, type IconName } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import { alertsStatus, askForAlerts } from '$lib/device/alerts';
  import { publicEnv } from '$lib/env';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import type { PageProps } from './$types';

  /**
   * Owner home (NAT-04 placeholder; native-apps-brief §2.2). The real screen
   * (today's figures from server aggregates, the approvals inbox, alerts,
   * biometric re-lock) is NAT-08. Until then it says so and links to the
   * screens that already have them. It shows no figures, so the STAFF money
   * rule can't be broken here; the gate keeps STAFF and ACCOUNTANT out
   * anyway. In the app it's also where alerts are explained and asked for,
   * never on first launch (§6.6).
   */
  let { data }: PageProps = $props();
  const o = $derived(data.owner);
  const appName = publicEnv().PUBLIC_APP_NAME;

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const firstName = $derived((data.user.name ?? '').trim().split(/\s+/)[0] ?? '');

  interface Row {
    href: string;
    icon: IconName;
    title: string;
    body: string;
  }
  const rows = $derived<Row[]>(
    o
      ? [
          ...(o.dashboard
            ? [
                {
                  href: `${o.tenant}/dashboard`,
                  icon: 'dashboard' as const,
                  title: 'Dashboard',
                  body: 'Today’s sales, orders and how the day compares.',
                },
              ]
            : []),
          ...(o.approvals
            ? [
                {
                  href: `${o.tenant}/orders/pending-approval`,
                  icon: 'approval' as const,
                  title: 'Orders waiting',
                  body: 'QR and online orders to accept or reject.',
                },
              ]
            : []),
          ...(o.reports
            ? [
                {
                  href: `${o.tenant}/dashboard/reports`,
                  icon: 'reports' as const,
                  title: 'Reports',
                  body: 'Sales, items and payments by day, week or month.',
                },
              ]
            : []),
        ]
      : [],
  );

  let alerts = $state<NativePushStatus | null>(null);
  let asking = $state(false);
  onMount(() => {
    if (!o?.allowed) return;
    void alertsStatus({ userId: data.user.id, businessId: o.businessId }).then((s) => (alerts = s));
  });
  async function turnOn() {
    if (!o) return;
    asking = true;
    try {
      alerts = await askForAlerts({ userId: data.user.id, businessId: o.businessId });
    } finally {
      asking = false;
    }
  }
</script>

<svelte:head><title>Home{o ? ` · ${o.businessName}` : ''}</title></svelte:head>

{#if !o}
  <!-- The tenant layout renders the business state. -->
{:else if !o.allowed}
  <StateNotice
    icon="home"
    title="Owner home is for owners and managers"
    body="Your role in {o.businessName} doesn’t include it. Choose another mode for this phone in Account › This device."
    href="/dashboard/device"
    action="Open This device"
  />
{:else}
  <div class="flex max-w-2xl flex-col gap-8 pb-6">
    <header class="flex flex-col gap-1.5">
      <h1
        class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-balance text-foreground"
      >
        {greeting}{firstName ? `, ${firstName}` : ''}
      </h1>
      <p class="text-sm leading-6 text-pretty text-muted-foreground">
        Today’s figures, approvals and alerts will gather here. For now they live on the dashboard
        and the orders screen.
      </p>
    </header>

    {#if rows.length}
      <nav aria-label="Owner shortcuts">
        <ul class="flex flex-col divide-y border-y">
          {#each rows as row (row.href)}
            <li>
              <a
                href={row.href}
                class="group flex min-h-16 items-center gap-3 py-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span
                  class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground group-hover:text-foreground"
                >
                  <Icon name={row.icon} size={20} variant="duotone" />
                </span>
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="text-[0.9375rem] font-medium text-foreground">{row.title}</span>
                  <span class="text-sm text-muted-foreground">{row.body}</span>
                </span>
                <Icon name="chevron-right" size={20} class="shrink-0 text-muted-foreground" />
              </a>
            </li>
          {/each}
        </ul>
      </nav>
    {/if}

    {#if alerts === 'prompt' || alerts === 'denied' || alerts === 'registered'}
      <section aria-labelledby="alerts-title" class="flex flex-col gap-3">
        <h2 id="alerts-title" class="text-base font-semibold text-foreground">
          Alerts on this phone
        </h2>
        {#if alerts === 'prompt'}
          <p class="text-sm leading-6 text-pretty text-muted-foreground">
            Get a notification when a QR or online order is waiting, or when something needs a
            manager. Notifications never show amounts on the lock screen.
          </p>
          <Button class="self-start" loading={asking} onclick={turnOn}>
            <Icon name="bell" size={20} />Turn on alerts
          </Button>
        {:else if alerts === 'registered'}
          <p class="flex items-center gap-2 text-sm text-muted-foreground">
            <Icon name="check-circle" size={16} class="text-success" />
            On. Choose which ones in Account › Notifications.
          </p>
        {:else}
          <p class="text-sm leading-6 text-pretty text-muted-foreground">
            Notifications are off for {appName} on this phone. Turn them on in the phone’s settings, under
            {appName} › Notifications.
          </p>
        {/if}
      </section>
    {/if}

    <p class="text-[0.8125rem] leading-5 text-muted-foreground">
      Coming to this screen: today’s figures at a glance, approving requests from the till, and a
      summary when the day closes.
    </p>
  </div>
{/if}
