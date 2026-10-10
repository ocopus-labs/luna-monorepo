<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Badge, Button, Icon, Sidebar } from '@ocopus/ui';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import Brand from '$lib/shell/Brand.svelte';
  import ShellPlanes from '$lib/shell/ShellPlanes.svelte';
  import UserMenu from '$lib/shell/UserMenu.svelte';

  /**
   * The admin console's shell (platform-admin §2.1): the same planes as the
   * account shell, a rail with the console's sections and the page plane.
   * The console is a desk tool: below 1024 px it asks for a larger screen
   * instead of squeezing tables onto a phone.
   */
  interface Props {
    user: { name: string; email: string; image?: string | null };
    children: Snippet;
  }

  let { user, children }: Props = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;

  const NAV = [
    {
      id: 'billing',
      label: 'Billing',
      items: [{ href: '/admin/subscriptions', label: 'Subscriptions', icon: 'billing' as const }],
    },
  ];
  const active = $derived(
    NAV.flatMap((g) => g.items).find(
      (i) => page.url.pathname === i.href || page.url.pathname.startsWith(`${i.href}/`),
    )?.href ?? null,
  );
</script>

<ShellPlanes contentClass="max-w-7xl">
  {#snippet railHeader()}
    <div class="flex items-center justify-between gap-2 px-3 pt-2">
      <a href="/admin" class="-m-1 rounded-lg p-1" aria-label="{appName} admin">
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
    <a href="/admin" class="-m-1 rounded-lg p-1" aria-label="{appName} admin">
      <Brand name={appName} />
    </a>
    <UserMenu {user} />
  {/snippet}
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
</ShellPlanes>
