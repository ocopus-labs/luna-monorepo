<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon, Sheet } from '@ocopus/ui';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import NavGroups from '$lib/shell/NavGroups.svelte';
  import type { ShellNavGroup } from '$lib/nav/tenant-nav';

  /**
   * The way out of the till (pos-redesign-brief §3.2): the app's nav as a
   * left sheet, with the till's own destinations first. Leaving keeps the
   * order on this device; the sheet says so instead of asking.
   */
  interface Props {
    open: boolean;
    businessName: string;
    businessLogo?: string | null;
    groups: readonly ShellNavGroup[];
    tillHref: string;
    homeHref: string;
    unsent: boolean;
    destinations: readonly {
      id: string;
      label: string;
      icon: import('@ocopus/ui').IconName;
      onSelect: () => void;
      badge?: number | null;
    }[];
    onOpenChange: (open: boolean) => void;
    /** The work surface's name ("Till", "Kitchen display"). */
    surfaceLabel?: string;
    leaveLabel?: string;
  }

  let {
    open,
    businessName,
    businessLogo = null,
    groups,
    tillHref,
    homeHref,
    unsent,
    destinations,
    onOpenChange,
    surfaceLabel,
    leaveLabel,
  }: Props = $props();
</script>

<Sheet.Root {open} {onOpenChange}>
  <Sheet.Content side="left" class="w-[min(20rem,100%-3rem)] gap-5">
    <Sheet.Header class="flex-row items-center gap-3 pr-12">
      <BusinessMark name={businessName} logo={businessLogo} size="lg" />
      <div class="flex min-w-0 flex-col gap-0.5">
        <Sheet.Title class="truncate">{businessName}</Sheet.Title>
        <Sheet.Description>{surfaceLabel ?? m.pos_rail_till()}</Sheet.Description>
      </div>
    </Sheet.Header>

    {#if destinations.length}
      <ul class="-mx-1 flex flex-col gap-1">
        {#each destinations as d (d.id)}
          <li>
            <Button
              variant="ghost"
              class="h-12 w-full justify-start gap-3 px-3"
              onclick={() => {
                onOpenChange(false);
                d.onSelect();
              }}
            >
              <Icon name={d.icon} size={20} />{d.label}
              {#if d.badge}<span class="ml-auto text-sm text-muted-foreground tabular-nums"
                  >{d.badge}</span
                >{/if}
            </Button>
          </li>
        {/each}
      </ul>
    {/if}

    <div class="flex flex-col gap-2 border-t pt-4">
      <Button variant="outline" href={homeHref} class="h-12 justify-start gap-3 px-3">
        <Icon name="arrow-left" size={20} />{leaveLabel ?? m.pos_nav_leave_till()}
      </Button>
      {#if unsent}
        <p class="text-sm text-muted-foreground">
          {m.pos_nav_unsent()}
        </p>
      {/if}
    </div>
    <div class="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
      <NavGroups
        {groups}
        activeHref={tillHref}
        label={m.pos_nav_app()}
        onNavigate={() => onOpenChange(false)}
      />
    </div>
  </Sheet.Content>
</Sheet.Root>
