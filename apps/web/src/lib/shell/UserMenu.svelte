<script lang="ts">
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import LayoutGrid from '@lucide/svelte/icons/layout-grid';
  import LogOut from '@lucide/svelte/icons/log-out';
  import Moon from '@lucide/svelte/icons/moon';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { Button, DropdownMenu, toast } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { signOutEverywhere } from '$lib/session/staff';
  import { toggleTheme } from '$lib/shell/theme';

  interface Props {
    user: { name: string; email: string };
    /** The caller's role in the current business, when inside one. */
    roleLabel?: string | null;
  }

  let { user, roleLabel = null }: Props = $props();
  const queryClient = useQueryClient();
  const initial = $derived((user.name || user.email).charAt(0).toUpperCase());
  let signingOut = $state(false);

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
        variant="ghost"
        class="gap-2 px-2"
        aria-label="Account menu for {user.name || user.email}"
      >
        <span
          class="flex size-8 items-center justify-center rounded-full bg-accent text-sm font-semibold text-accent-foreground"
          aria-hidden="true">{initial}</span
        >
        <span class="hidden max-w-40 truncate text-left sm:block">
          <span class="block truncate text-sm leading-5 font-medium">{user.name || user.email}</span
          >
          {#if roleLabel}<span class="block truncate text-xs text-muted-foreground"
              >{roleLabel}</span
            >{/if}
        </span>
        <ChevronDown class="hidden text-muted-foreground sm:block" />
      </Button>
    {/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content align="end" class="w-64">
    <DropdownMenu.Group>
      <DropdownMenu.GroupHeading class="flex flex-col gap-0.5">
        <span class="truncate text-sm font-medium text-foreground">{user.name}</span>
        <span class="truncate font-normal">{user.email}</span>
      </DropdownMenu.GroupHeading>
      <DropdownMenu.Item onSelect={() => goto('/dashboard')}>
        <LayoutGrid /> All businesses
      </DropdownMenu.Item>
      <DropdownMenu.Item onSelect={toggleTheme}>
        <Moon /> Switch theme (this device)
      </DropdownMenu.Item>
    </DropdownMenu.Group>
    <DropdownMenu.Separator />
    <DropdownMenu.Item variant="destructive" disabled={signingOut} onSelect={signOut}>
      <LogOut /> Sign out
    </DropdownMenu.Item>
  </DropdownMenu.Content>
</DropdownMenu.Root>
