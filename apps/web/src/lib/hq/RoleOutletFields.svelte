<script lang="ts">
  import type { BrandOutlet } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Checkbox, Field, RadioGroup, type RadioOption } from '@ocopus/ui';

  /**
   * An HQ member's role and, for an area manager, its outlets
   * (franchise-plan §2.7). Owner is offered only to the founding owner (the
   * server enforces it: `FOUNDING_OWNER_REQUIRED`). An area manager is
   * MANAGER at its outlets (a franchisee's only with HQ access "manager")
   * and sees only them in HQ.
   */
  interface Props {
    role: string;
    businessIds: string[];
    outlets: readonly BrandOutlet[];
    founder: boolean;
  }
  let { role = $bindable(), businessIds = $bindable(), outlets, founder }: Props = $props();
  const uid = $props.id();

  const roleOptions = $derived<RadioOption[]>([
    {
      value: 'area_manager',
      label: m.hq_role_area_manager(),
      description: m.hq_team_role_area_desc(),
    },
    { value: 'viewer', label: m.hq_role_viewer(), description: m.hq_team_role_viewer_desc() },
    ...(founder
      ? [
          {
            value: 'franchise_owner',
            label: m.hq_role_owner(),
            description: m.hq_team_role_owner_desc(),
          },
        ]
      : []),
  ]);

  function toggle(id: string, on: boolean) {
    businessIds = on ? [...new Set([...businessIds, id])] : businessIds.filter((x) => x !== id);
  }
</script>

<Field.Root>
  <Field.Label>{m.hq_team_role_label()}</Field.Label>
  <RadioGroup
    aria-label={m.hq_team_role_label()}
    options={roleOptions}
    value={role}
    onValueChange={(v) => (role = v)}
  />
</Field.Root>

{#if role === 'area_manager'}
  <fieldset class="flex flex-col gap-2" aria-describedby="{uid}-hint">
    <legend class="text-sm font-medium text-foreground">{m.hq_team_outlets_label()}</legend>
    <p id="{uid}-hint" class="text-sm text-muted-foreground">{m.hq_team_outlets_hint()}</p>
    {#if outlets.length === 0}
      <p class="text-sm text-muted-foreground">{m.hq_no_outlets_title()}</p>
    {:else}
      <ul class="flex max-h-64 flex-col divide-y overflow-y-auto border-y">
        {#each outlets as o (o.id)}
          <li>
            <Field.Root orientation="horizontal" class="min-h-11 flex-nowrap items-center gap-3">
              <Checkbox
                checked={businessIds.includes(o.id)}
                onCheckedChange={(v) => toggle(o.id, v === true)}
              />
              <Field.Label class="text-sm font-normal text-foreground">{o.name}</Field.Label>
            </Field.Root>
          </li>
        {/each}
      </ul>
    {/if}
  </fieldset>
{/if}
