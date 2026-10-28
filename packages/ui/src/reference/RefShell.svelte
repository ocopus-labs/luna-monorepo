<script lang="ts" module>
  import type { IconName } from '../icons/registry';

  export interface RefNavGroup {
    label?: string;
    items: ReadonlyArray<{ label: string; icon: IconName; active?: boolean; count?: number }>;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Sidebar } from '../sidebar';
  import { cn } from '../utils';

  /**
   * Storybook only: the live app shell's planes (apps/web ShellPlanes) around
   * a reference page, so the screenshots show the page where it will live:
   * tinted canvas, sidebar plane, inset content surface. Every word comes in
   * through props (story data).
   */
  interface Props {
    business: { name: string; sub: string; initial: string };
    nav: readonly RefNavGroup[];
    navLabel: string;
    user: { name: string; email: string; initial: string };
    /** The content column's width class (pages never set their own). */
    contentClass?: string;
    children: Snippet;
  }

  let { business, nav, navLabel, user, contentClass = 'max-w-[76rem]', children }: Props =
    $props();
</script>

<div class="min-h-dvh bg-canvas p-3 md:flex md:items-start md:gap-3">
  <aside
    class="sticky top-3 hidden h-[calc(100dvh-1.5rem)] w-60 shrink-0 flex-col gap-5 rounded-[1.25rem] bg-sidebar p-3 text-sidebar-foreground md:flex lg:w-64"
  >
    <div class="flex items-center gap-3 rounded-xl bg-sidebar-accent p-2.5">
      <span
        class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground"
        >{business.initial}</span
      >
      <span class="flex min-w-0 flex-col">
        <span class="text-sm leading-5 font-semibold">{business.name}</span>
        <span class="text-xs leading-4 text-muted-foreground">{business.sub}</span>
      </span>
    </div>
    <div class="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
      <Sidebar.Nav label={navLabel}>
        {#each nav as group, gi (gi)}
          <Sidebar.Group label={group.label}>
            {#each group.items as item (item.label)}
              <Sidebar.Item
                href="#nav"
                label={item.label}
                icon={item.icon}
                active={item.active}
                count={item.count}
              />
            {/each}
          </Sidebar.Group>
        {/each}
      </Sidebar.Nav>
    </div>
    <div class="flex items-center gap-3 border-t border-sidebar-border px-1 pt-3">
      <span
        class="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold"
        >{user.initial}</span
      >
      <span class="flex min-w-0 flex-col">
        <span class="text-sm leading-5 font-medium">{user.name}</span>
        <span class="text-xs leading-4 break-all text-muted-foreground">{user.email}</span>
      </span>
    </div>
  </aside>
  <div
    class="flex min-h-[calc(100dvh-1.5rem)] min-w-0 flex-1 flex-col rounded-[1.25rem] bg-background shadow-xs"
  >
    <main class="flex w-full min-w-0 flex-1 flex-col px-4 pt-8 pb-14 sm:px-8 lg:px-12 lg:pt-11">
      <div class={cn('mx-auto flex w-full min-w-0 flex-1 flex-col', contentClass)}>
        {@render children()}
      </div>
    </main>
  </div>
</div>
