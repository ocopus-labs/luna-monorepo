<script lang="ts">
  import { Avatar, Button, ConfirmDialog, DropdownMenu, Icon, cn, toast } from '@ocopus/ui';
  import { offlineOutbox } from '$lib/offline/outbox.svelte';
  import { deviceProfile } from '$lib/device/profile.svelte';
  import { cloudImage } from '$lib/media/image';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { goto } from '$app/navigation';
  import { signOutEverywhere } from '$lib/session/staff';
  import { toggleTheme } from '$lib/shell/theme';
  import { currentInstallAction, startInstall } from '$lib/pwa/install.svelte';

  interface Props {
    user: { name: string; email: string; image?: string | null };
    /** The caller's role in the current business, when inside one. */
    roleLabel?: string | null;
    /** Full-width trigger with name and email, for the account rail footer. */
    wide?: boolean;
    /** Avatar only (the till's top bar on smaller screens). */
    compact?: boolean;
  }

  let { user, roleLabel = null, wide = false, compact = false }: Props = $props();
  const queryClient = useQueryClient();
  const displayName = $derived(user.name || user.email);
  let signingOut = $state(false);
  // Install (pwa-brief §5.1): hidden once installed or where the browser can't.
  const install = $derived(currentInstallAction());

  // Unsent sales on this till (OFF-04, FND-FR-74): they stay on the device
  // and send when someone signs in again, but say so before signing out.
  let unsentOpen = $state(false);
  const unsent = $derived(offlineOutbox.unsent());
  function askSignOut() {
    if (unsent > 0) {
      unsentOpen = true;
      return;
    }
    void signOut();
  }

  async function signOut() {
    signingOut = true;
    try {
      await signOutEverywhere(queryClient);
    } catch {
      signingOut = false;
      toast.error("Couldn't sign out", { description: 'Check your connection and try again.' });
    }
  }
</script>

<DropdownMenu.Root>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        data-rail-item={wide ? '' : undefined}
        variant="ghost"
        class={cn('gap-2 px-2', wide && 'h-auto w-full justify-start py-2 text-left')}
      >
        <Avatar name={displayName} src={cloudImage(user.image, 'avatar')} size="sm" />
        <span
          data-rail-hide
          class={cn(
            'max-w-40 truncate text-left',
            wide ? 'block min-w-0 flex-1' : compact ? 'hidden' : 'hidden sm:block',
          )}
          aria-hidden="true"
        >
          <span class="block truncate text-sm leading-5 font-medium">{displayName}</span>
          {#if roleLabel}
            <span class="block truncate text-xs text-muted-foreground">{roleLabel}</span>
          {:else if wide}
            <span class="block truncate text-xs font-normal text-muted-foreground"
              >{user.email}</span
            >
          {/if}
        </span>
        <span class="sr-only">{displayName}{roleLabel ? `, ${roleLabel}` : ''}, account menu</span>
        <span data-rail-hide class="contents"
          ><Icon
            name={wide ? 'chevrons-up-down' : 'chevron-down'}
            class={cn('text-muted-foreground', !wide && 'hidden sm:block', compact && 'sm:hidden')}
          /></span
        >
      </Button>
    {/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content align={wide ? 'start' : 'end'} side={wide ? 'top' : 'bottom'} class="w-64">
    <DropdownMenu.Group>
      <DropdownMenu.GroupHeading class="flex flex-col gap-0.5">
        <span class="truncate text-sm font-medium text-foreground">{user.name}</span>
        <span class="truncate font-normal">{user.email}</span>
      </DropdownMenu.GroupHeading>
      <DropdownMenu.Item onSelect={() => goto('/dashboard')}>
        <Icon name="businesses" /> All businesses
      </DropdownMenu.Item>
      <DropdownMenu.Item onSelect={() => goto('/dashboard/settings')}>
        <Icon name="profile" /> Account settings
      </DropdownMenu.Item>
      <DropdownMenu.Item onSelect={() => goto('/dashboard/billing')}>
        <Icon name="billing" /> Plan and billing
      </DropdownMenu.Item>
      <!-- pwa-brief §6.8: order alerts are set per device, from Account › Notifications. -->
      <DropdownMenu.Item onSelect={() => goto('/dashboard/notifications#device')}>
        <Icon name="notifications" /> Notifications on this device
      </DropdownMenu.Item>
      <DropdownMenu.Item onSelect={toggleTheme}>
        <Icon name="theme" /> Switch theme (this device)
      </DropdownMenu.Item>
      {#if install}
        <DropdownMenu.Item onSelect={startInstall} data-testid="install-app">
          {#if install === 'ios-sheet'}
            <Icon name="add-square" /> Add to Home Screen
          {:else}
            <Icon name="download" /> Install app
          {/if}
        </DropdownMenu.Item>
      {/if}
    </DropdownMenu.Group>
    <DropdownMenu.Separator />
    <DropdownMenu.Item variant="destructive" disabled={signingOut} onSelect={askSignOut}>
      <Icon name="logout" /> Sign out
    </DropdownMenu.Item>
  </DropdownMenu.Content>
</DropdownMenu.Root>

<ConfirmDialog
  bind:open={unsentOpen}
  title="Sales on this till haven't been sent"
  description={deviceProfile.shared
    ? `${unsent} ${unsent === 1 ? 'action is' : 'actions are'} still waiting to reach the server. They stay on this till and send when someone signs in here again. Sign out anyway?`
    : `${unsent} ${unsent === 1 ? 'action is' : 'actions are'} still waiting to reach the server. They stay on this device and send when you sign in here again. Sign out anyway?`}
  confirmLabel="Sign out"
  tone="destructive"
  busy={signingOut}
  onConfirm={() => {
    unsentOpen = false;
    void signOut();
  }}
/>
