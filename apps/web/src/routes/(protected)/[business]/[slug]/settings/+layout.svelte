<script lang="ts">
  import { launchEssentials, type Essential } from '@ocopus/client-core';
  import { Button, Icon, Sheet } from '@ocopus/ui';
  import { goto, pushState } from '$app/navigation';
  import { page } from '$app/state';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import SettingsRail from '$lib/settings/SettingsRail.svelte';
  import { activeSection, visibleRail, type SettingsSectionId } from '$lib/settings/access';
  import {
    businessQuery,
    createSettingsWorkspace,
    onlineStoreQuery,
    readinessQuery,
    taxQuery,
  } from '$lib/settings/context.svelte';
  import type { LayoutProps } from './$types';

  /**
   * The settings shell (settings-brief §2–3): the grouped section rail with
   * launch essentials from `xl`, a "Settings · <section>" sheet below it, and
   * the page column. Essentials are derived from data on every load and are
   * never stored (SET-FR-67).
   */
  let { data, children }: LayoutProps = $props();

  const ctx = $derived(data.outcome === 'ok' ? data.context : null);
  const access = $derived(data.settings);
  // svelte-ignore state_referenced_locally
  const ws = ctx && access ? createSettingsWorkspace(() => ctx!, () => access!) : null;

  const groups = $derived(access ? visibleRail(access) : []);
  const current = $derived(ws ? activeSection(page.url.pathname, ws.base) : null);
  const readable = $derived(!!current && !!access?.sections[current.id].read);

  const business = ws ? businessQuery(ws) : null;
  const tax = ws ? taxQuery(ws) : null;
  const readiness = ws ? readinessQuery(ws) : null;
  const store = ws ? onlineStoreQuery(ws) : null;

  const essentials = $derived.by((): Essential[] => {
    if (!access || !business?.data) return [];
    return launchEssentials({
      readiness: access.readiness ? (readiness?.data ?? undefined) : undefined,
      tax: access.taxRead ? (tax?.data ?? undefined) : undefined,
      businessHours: access.sections.hours.read ? business.data.businessHours : undefined,
      serviceCharge: access.sections.tax.read ? business.data.serviceCharge : undefined,
      onlineStoreEnabled: access.sections['online-ordering'].read
        ? store?.data?.enabled
        : undefined,
    });
  });
  const ESSENTIAL_SECTION: Record<Essential['id'], SettingsSectionId> = {
    gateway: 'credentials',
    tax: 'tax',
    hours: 'hours',
    serviceCharge: 'tax',
    onlineStore: 'online-ordering',
  };
  const marks = $derived.by(() => {
    const out: Partial<Record<SettingsSectionId, 'ready' | 'attention'>> = {};
    for (const e of essentials) {
      const id = ESSENTIAL_SECTION[e.id];
      if (!e.ready) out[id] = 'attention';
      else if (out[id] !== 'attention') out[id] = 'ready';
    }
    return out;
  });

  const sheetOpen = $derived(page.state.sheet === 'settings-sections');
  function setSheet(open: boolean) {
    if (open && !sheetOpen) pushState('', { sheet: 'settings-sections' });
    else if (!open && sheetOpen) history.back();
  }
  function navigateFromSheet(event: MouseEvent) {
    const anchor = (event.target as HTMLElement | null)?.closest('a');
    if (!anchor || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    void goto(anchor.getAttribute('href') ?? ws?.base ?? '/', { replaceState: true, state: {} });
  }
</script>

{#if !ws || !access}
  {@render children()}
{:else if groups.length === 0}
  <StateNotice
    icon="forbidden"
    title="Settings are for owners and managers"
    body="Your role in this business doesn't include settings. Ask an owner if you need to change something."
    href={ws.tenant}
    action="Back to the business"
  />
{:else}
  <div class="grid gap-x-10 xl:grid-cols-[13rem_minmax(0,1fr)]" data-settings-shell>
    <aside class="hidden xl:block">
      <div class="sticky top-6 flex max-h-[calc(100dvh-3rem)] flex-col overflow-y-auto pb-6">
        <SettingsRail
          {groups}
          base={ws.base}
          active={current?.id ?? null}
          {essentials}
          {marks}
        />
      </div>
    </aside>

    <div class="flex min-w-0 flex-col">
      <div class="mb-6 xl:hidden">
        <Button
          variant="outline"
          class="w-full justify-between sm:w-auto"
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          onclick={() => setSheet(true)}
        >
          <span class="flex items-center gap-2">
            <Icon name="settings" size={20} />
            <span>Settings</span>
            {#if current}
              <span class="text-muted-foreground" aria-hidden="true">·</span>
              <span>{current.label}</span>
            {/if}
          </span>
          <Icon name="chevron-down" size={16} />
        </Button>
      </div>

      {#if current && !readable}
        <StateNotice
          icon={access.sections[current.id].reason === 'feature_disabled' ? 'lock' : 'forbidden'}
          title={access.sections[current.id].reason === 'feature_disabled'
            ? `${current.label} is turned off`
            : `You can't change ${current.label.toLowerCase()}`}
          body={access.sections[current.id].reason === 'feature_disabled'
            ? 'Turn the feature on in Features to set it up.'
            : access.sections[current.id].reason === 'plan'
              ? "Your owner's plan doesn't include this."
              : "Your role in this business doesn't include this section. Ask an owner if you need access."}
          href={access.sections[current.id].reason === 'feature_disabled' && access.sections.features.read
            ? `${ws.base}/features`
            : `${ws.base}${groups[0]?.items[0]?.path ?? ''}`}
          action={access.sections[current.id].reason === 'feature_disabled' ? 'Open Features' : 'Open settings'}
        />
      {:else}
        {@render children()}
      {/if}
    </div>
  </div>

  <Sheet.Root bind:open={() => sheetOpen, setSheet}>
    <Sheet.Content side="bottom" class="gap-4 px-3 pt-4">
      <Sheet.Header class="px-2 pr-12">
        <Sheet.Title>Settings</Sheet.Title>
        <Sheet.Description>{ws.name}</Sheet.Description>
      </Sheet.Header>
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="min-h-0 overflow-y-auto pb-6" onclick={navigateFromSheet}>
        <SettingsRail
          {groups}
          base={ws.base}
          active={current?.id ?? null}
          {essentials}
          {marks}
          label="Settings sections"
        />
      </div>
    </Sheet.Content>
  </Sheet.Root>
{/if}
