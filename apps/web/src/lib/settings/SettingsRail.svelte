<script lang="ts">
  import type { Essential } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Icon, cn } from '@ocopus/ui';
  import type { RailGroup, SettingsSectionId } from './access';
  import { currentHelpLinks, helpIcon, helpLabel } from '$lib/shell/help-links';

  /**
   * The settings section rail (settings-brief §1.1, §2): grouped rows with a
   * quiet icon, a muted fill on the active one, and a "needs attention"
   * marker on the rows a launch essential points at: a dot for needs
   * attention and a check for ready (different shapes, never colour alone;
   * the words are for screen readers). "N of M launch essentials" heads it.
   */
  interface Props {
    groups: readonly RailGroup[];
    base: string;
    active: SettingsSectionId | null;
    essentials: readonly Essential[];
    /** Which rail row each essential marks. */
    marks: Partial<Record<SettingsSectionId, 'ready' | 'attention'>>;
    /** Called on a row click (the mobile sheet replaces history with it). */
    onNavigate?: (event: MouseEvent, href: string) => void;
    label?: string;
  }

  let { groups, base, active, essentials, marks, onNavigate, label }: Props = $props();
  // CQ-17b: only what launch needs is counted; choices (a gateway, hours, the
  // online store) are marked on their rows when set, never as missing.
  const required = $derived(essentials.filter((e) => !e.optional));
  const done = $derived(required.filter((e) => e.ready).length);
  // CQ-10: help sits under the sections, where an owner setting up looks for it.
  const helpLinks = currentHelpLinks();
</script>

<nav aria-label={label ?? m.nav_settings()} class="flex flex-col gap-6">
  {#if required.length > 0}
    <div class="flex flex-col gap-2 px-3" data-testid="launch-essentials">
      <p class="text-sm font-medium text-foreground">
        {m.settings_rail_essentials({ done, total: required.length })}
      </p>
      <div class="flex gap-1" aria-hidden="true">
        {#each required as e (e.id)}
          <span class={cn('h-1 flex-1 rounded-full', e.ready ? 'bg-primary-ink' : 'bg-border')}
          ></span>
        {/each}
      </div>
    </div>
  {/if}

  {#each groups as group (group.id)}
    <div class="flex flex-col gap-1">
      <p class="px-3 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {group.label}
      </p>
      <ul class="flex flex-col gap-0.5">
        {#each group.items as item (item.id)}
          {@const current = item.id === active}
          {@const mark = marks[item.id]}
          <li>
            <a
              href="{base}{item.path}"
              aria-current={current ? 'page' : undefined}
              onclick={(event) => onNavigate?.(event, `${base}${item.path}`)}
              class={cn(
                'flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors',
                'outline-none focus-visible:ring-2 focus-visible:ring-ring',
                current
                  ? 'bg-muted font-medium text-foreground'
                  : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
              )}
            >
              <Icon name={item.icon} size={20} variant={current ? 'duotone' : 'linear'} />
              <span class="min-w-0 flex-1 truncate">{item.label}</span>
              {#if mark === 'attention'}
                <span class="flex items-center gap-1.5 text-xs text-warning-soft-foreground">
                  <span class="size-1.5 rounded-full bg-warning" aria-hidden="true"></span>
                  <span class="sr-only">{m.settings_rail_needs_attention()}</span>
                </span>
              {:else if mark === 'ready'}
                <span class="text-success-soft-foreground">
                  <Icon name="check" size={16} />
                  <span class="sr-only">{m.settings_rail_ready()}</span>
                </span>
              {/if}
            </a>
          </li>
        {/each}
      </ul>
    </div>
  {/each}

  <div class="flex flex-col gap-1" data-testid="settings-help">
    <p class="px-3 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
      {m.shell_help_title()}
    </p>
    <ul class="flex flex-col gap-0.5">
      {#each helpLinks as link (link.id)}
        <li>
          <a
            href={link.href}
            target={link.external ? '_blank' : undefined}
            rel={link.external ? 'noopener noreferrer' : undefined}
            class={cn(
              'flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors',
              'outline-none focus-visible:ring-2 focus-visible:ring-ring',
              'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
            )}
          >
            <Icon name={helpIcon(link.id)} size={20} />
            <span class="min-w-0 flex-1 truncate">{helpLabel(link.id)}</span>
            {#if link.external}
              <Icon name="arrow-up-right" size={16} />
              <span class="sr-only">{m.ui_sidebar_new_tab()}</span>
            {/if}
          </a>
        </li>
      {/each}
    </ul>
  </div>
</nav>
