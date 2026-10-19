<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Switch, cn } from '@ocopus/ui';
  import type { PermissionGroupView } from './permissions';

  /**
   * One switch per role-default permission, grouped by area with a count
   * ("Orders · 4 of 5"), labelled in the business's words (team-brief §5.3).
   * Off means revoked. A permission the actor doesn't hold is disabled with
   * the reason (TEAM-FR-12).
   */
  interface Props {
    groups: readonly PermissionGroupView[];
    selected: readonly string[];
    /** What the actor may grant: their own effective permissions. */
    grantable: ReadonlySet<string>;
    disabled?: boolean;
    onToggle: (key: string, on: boolean) => void;
    class?: string;
  }

  let {
    groups,
    selected,
    grantable,
    disabled = false,
    onToggle,
    class: className,
  }: Props = $props();
  const chosen = $derived(new Set(selected));
</script>

<div class={cn('flex flex-col gap-6', className)}>
  {#each groups as group (group.id)}
    {@const on = group.rows.filter((r) => chosen.has(r.key)).length}
    <section aria-labelledby="perm-group-{group.id}" class="flex flex-col">
      <h3
        id="perm-group-{group.id}"
        class="flex items-baseline gap-2 pb-2 text-[0.875rem] font-semibold text-foreground"
      >
        {group.label}
        <span class="text-[0.8125rem] font-normal text-muted-foreground tabular-nums"
          >{m.team_perm_count({ on, total: group.rows.length })}</span
        >
      </h3>
      <ul class="flex flex-col divide-y border-y">
        {#each group.rows as row (row.key)}
          {@const isOn = chosen.has(row.key)}
          {@const canGrant = grantable.has(row.key)}
          <li class="flex min-h-14 items-center gap-4 py-2.5">
            <div class="flex min-w-0 flex-1 flex-col">
              <span id="perm-{row.key}" class="text-[0.875rem] text-foreground">
                {row.label}
                {#if !isOn}<span class="ml-1.5 text-[0.75rem] text-muted-foreground">{m.team_perm_revoked()}</span
                  >{/if}
              </span>
              {#if !canGrant}
                <span class="text-[0.75rem] text-muted-foreground"
                  >{m.team_perm_not_held()}</span
                >
              {:else if row.description}
                <span class="text-[0.75rem] leading-5 text-muted-foreground">{row.description}</span
                >
              {/if}
            </div>
            <Switch
              checked={isOn}
              disabled={disabled || (!canGrant && !isOn)}
              aria-label={row.fullLabel}
              onCheckedChange={(v: boolean) => onToggle(row.key, v)}
            />
          </li>
        {/each}
      </ul>
    </section>
  {/each}
</div>
