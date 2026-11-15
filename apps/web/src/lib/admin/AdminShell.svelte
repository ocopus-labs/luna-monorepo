<script lang="ts">
  import type { Snippet } from 'svelte';
  import { setAdminMaintenance, toPresentedError } from '@ocopus/client-core';
  import { Alert, Badge, Button, Icon, Sidebar, toast, type IconName } from '@ocopus/ui';
  import { invalidate } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import Brand from '$lib/shell/Brand.svelte';
  import ShellPlanes from '$lib/shell/ShellPlanes.svelte';
  import UserMenu from '$lib/shell/UserMenu.svelte';
  import StepUpDialog from './StepUpDialog.svelte';
  import { formatUntil } from './format';

  /**
   * The admin console's shell (platform-admin §2.1): the same planes as the
   * account shell, a rail with the console's sections and the page plane.
   * The console is a desk tool: below 1024 px it asks for a larger screen.
   * It refuses to run without two-step verification (D15), carries the
   * persistent "Maintenance is on" banner (pa20) and the one step-up prompt.
   */
  interface Props {
    user: { name: string; email: string; image?: string | null };
    maintenance: { message: string | null; until: string | null } | null;
    twoFactorBlocked: boolean;
    children: Snippet;
  }

  let { user, maintenance, twoFactorBlocked, children }: Props = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;
  const client = browserStaffClient();

  interface NavItem {
    href: string;
    label: string;
    icon: IconName;
    exact?: boolean;
  }
  const NAV: { id: string; label: string; items: NavItem[] }[] = [
    {
      id: 'overview',
      label: 'Overview',
      items: [
        { href: '/admin', label: 'Overview', icon: 'dashboard', exact: true },
        { href: '/admin/revenue', label: 'Revenue', icon: 'reports' },
        { href: '/admin/analytics', label: 'Analytics', icon: 'analytics' },
      ],
    },
    {
      id: 'customers',
      label: 'Customers',
      items: [
        { href: '/admin/businesses', label: 'Businesses', icon: 'businesses' },
        { href: '/admin/users', label: 'Users', icon: 'team' },
      ],
    },
    {
      id: 'billing',
      label: 'Billing',
      items: [
        { href: '/admin/subscriptions', label: 'Subscriptions', icon: 'billing' },
        { href: '/admin/plans', label: 'Plans', icon: 'tag' },
        { href: '/admin/invoices', label: 'Invoices', icon: 'receipts' },
      ],
    },
    {
      id: 'platform',
      label: 'Platform',
      items: [
        { href: '/admin/monitoring', label: 'Monitoring', icon: 'timeline' },
        { href: '/admin/webhooks', label: 'Webhooks', icon: 'link' },
        { href: '/admin/announcements', label: 'Announcements', icon: 'bell' },
        { href: '/admin/ai', label: 'AI providers', icon: 'assistant' },
        { href: '/admin/audit', label: 'Audit log', icon: 'history' },
        { href: '/admin/incidents', label: 'Incidents', icon: 'security' },
        { href: '/admin/privacy-requests', label: 'Privacy requests', icon: 'privacy' },
        { href: '/admin/reviews', label: 'Hidden reviews', icon: 'reviews' },
        { href: '/admin/settings', label: 'Maintenance', icon: 'maintenance' },
        { href: '/admin/dev/charts', label: 'Chart gallery', icon: 'code' },
      ],
    },
  ];
  const active = $derived(
    NAV.flatMap((g) => g.items).find((i) =>
      i.exact
        ? page.url.pathname === i.href
        : page.url.pathname === i.href || page.url.pathname.startsWith(`${i.href}/`),
    )?.href ?? null,
  );

  let turningOff = $state(false);
  async function turnOff() {
    turningOff = true;
    try {
      await setAdminMaintenance(client, { on: false, message: null, until: null });
      toast.success('Maintenance is off', { description: 'Everyone can use the product again.' });
      await invalidate('admin:shell');
    } catch (error) {
      toast.error('Couldn’t turn maintenance off', {
        description: toPresentedError(error).message,
      });
    } finally {
      turningOff = false;
    }
  }
</script>

<ShellPlanes contentClass="max-w-7xl" bottomNav={false}>
  {#snippet railHeader()}
    <div class="flex items-center justify-between gap-2 px-3 pt-2">
      <a
        href="/admin"
        class="-m-1 flex min-h-11 items-center rounded-lg px-1"
        aria-label="{appName} admin"
      >
        <Brand name={appName} />
      </a>
      <Badge tone="outline">Admin</Badge>
    </div>
  {/snippet}
  {#snippet railNav()}
    <Sidebar.Nav label="Admin">
      {#each NAV as group (group.id)}
        <Sidebar.Group label={group.label}>
          {#each group.items as item (item.href)}
            <Sidebar.Item
              href={item.href}
              label={item.label}
              icon={item.icon}
              active={item.href === active}
            />
          {/each}
        </Sidebar.Group>
      {/each}
    </Sidebar.Nav>
  {/snippet}
  {#snippet railFooter()}
    <a
      href="/dashboard"
      class="flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-foreground"
    >
      <Icon name="arrow-left" size={16} /> Back to your account
    </a>
    <div class="border-t border-sidebar-border pt-2">
      <UserMenu {user} wide />
    </div>
  {/snippet}
  {#snippet mobileHeader()}
    <a
      href="/admin"
      class="-m-1 flex min-h-11 items-center rounded-lg px-1"
      aria-label="{appName} admin"
    >
      <Brand name={appName} />
    </a>
    <UserMenu {user} />
  {/snippet}

  {#if maintenance}
    <div data-testid="maintenance-banner" class="mb-6">
      <Alert tone="warning" title="Maintenance is on" role="status">
        Everyone except super admins sees the maintenance page{maintenance.until
          ? `, expected back ${formatUntil(maintenance.until)}`
          : ''}.
        {#snippet actions()}
          <Button size="sm" variant="outline" loading={turningOff} onclick={turnOff}
            >Turn off</Button
          >
        {/snippet}
      </Alert>
    </div>
  {/if}

  {#if twoFactorBlocked}
    <div class="flex flex-col items-start gap-4 pt-6" data-testid="admin-2fa-required">
      <span
        class="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground"
        aria-hidden="true"><Icon name="two-factor" size={20} /></span
      >
      <div class="flex flex-col gap-1.5">
        <h1 class="text-xl font-semibold tracking-tight text-foreground">
          Turn on two-step verification
        </h1>
        <p class="max-w-md text-sm leading-6 text-muted-foreground">
          The admin console can change any business’s billing and data, so it only opens for super
          admins with two-step verification. Turn it on in your security settings, then come back.
        </p>
      </div>
      <Button href="/dashboard/security"><Icon name="security" /> Open security settings</Button>
    </div>
  {:else}
    <div class="hidden min-w-0 flex-1 flex-col lg:flex">
      {@render children()}
    </div>
    <div
      class="flex flex-1 flex-col items-start gap-4 pt-6 lg:hidden"
      data-testid="admin-small-screen"
    >
      <span
        class="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground"
        aria-hidden="true"><Icon name="device-desktop" size={20} /></span
      >
      <div class="flex flex-col gap-1.5">
        <h1 class="text-xl font-semibold tracking-tight text-foreground">Use a larger screen</h1>
        <p class="max-w-sm text-sm leading-6 text-muted-foreground">
          The admin console needs at least 1024 px of width for its tables. Open it on a laptop or a
          tablet in landscape.
        </p>
      </div>
      <Button href="/dashboard" variant="outline"
        ><Icon name="arrow-left" /> Back to your account</Button
      >
    </div>
  {/if}
</ShellPlanes>

<StepUpDialog {client} />
