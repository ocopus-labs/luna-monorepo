<script lang="ts">
  import { Icon } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';

  /**
   * How you hear about your orders (CX3 placeholder; the switches and push
   * devices come with CX10). Says only what happens today: order updates by
   * SMS when the business sends them, nothing else, no offers.
   */
  const appName = publicEnv().PUBLIC_APP_NAME;

  const rows = $derived([
    { icon: 'orders' as const, title: m.store_acct_notify_orders(), body: m.store_acct_notify_orders_body(), state: m.store_acct_notify_sms() },
    { icon: 'mail' as const, title: m.store_acct_notify_email(), body: m.store_acct_notify_email_body(), state: m.store_acct_notify_later() },
    { icon: 'bell' as const, title: m.store_acct_notify_push(), body: m.store_acct_notify_push_body(), state: m.store_acct_notify_later() },
    { icon: 'campaigns' as const, title: m.store_acct_notify_offers(), body: m.store_acct_notify_offers_body({ name: appName }), state: m.store_acct_notify_off() },
  ]);
</script>

<svelte:head><title>{m.store_acct_title({ section: m.store_acct_notifications(), name: appName })}</title></svelte:head>

<h1 class="font-heading text-[1.875rem] leading-tight font-semibold tracking-[-0.02em]">
  {m.store_acct_notifications()}
</h1>
<p class="mt-2 text-[0.9375rem] leading-6 text-muted-foreground">{m.store_acct_notifications_intro()}</p>

<ul class="mt-6 divide-y divide-border border-t border-border" data-testid="notification-rows">
  {#each rows as r (r.title)}
    <li class="flex items-start gap-4 py-4">
      <Icon name={r.icon} size={24} class="mt-0.5 shrink-0 text-muted-foreground" />
      <div class="min-w-0 flex-1">
        <p class="font-medium">{r.title}</p>
        <p class="mt-0.5 text-sm leading-6 text-muted-foreground">{r.body}</p>
      </div>
      <span class="shrink-0 pt-0.5 text-sm font-medium text-muted-foreground">{r.state}</span>
    </li>
  {/each}
</ul>
