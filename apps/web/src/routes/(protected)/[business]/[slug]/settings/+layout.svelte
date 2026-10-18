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
  const ws =
    ctx && access
      ? createSettingsWorkspace(
          () => ctx!,
          () => access!,
        )
      : null;

  const groups = $derived(access ? visibleRail(access) : []);
  const current = $derived(ws ? activeSection(page.url.pathname, ws.base) : null);
  const readable = $derived(!!current && !!access?.sections[current.id].read);
  // An editor with its own live preview (Guest pages, GC3) needs the width:
  // its section list moves into the "Settings · …" sheet at every size.
  const fullWidth = $derived(current?.id === 'guest-pages' && readable);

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

  // Why the current section can't be opened, in words (SET-FR-01/03).
  const notice = $derived.by(() => {
    if (!ws || !access || !current || readable) return null;
    const reason = access.sections[current.id].reason;
    const label = current.label;
    if (reason === 'feature_disabled' || reason === 'feature_unavailable_for_type') {
      return {
        icon: 'lock' as const,
        title: `${label} is turned off`,
        body: access.sections.features.write
          ? 'Turn the feature on in Features to set it up here.'
          : 'An owner can turn it on in Features.',
        href: access.sections.features.read ? `${ws.base}/features` : null,
        action: 'Open Features',
      };
    }
    if (reason === 'plan') {
      return {
        icon: 'lock' as const,
        title: `${label} isn't on your plan`,
        body: access.isOwner
          ? 'Compare the plans to see which one adds it.'
          : "The owner's plan doesn't include it. Ask them to upgrade.",
        href: access.isOwner ? `${ws.base}/billing` : null,
        action: 'See plans',
      };
    }
    return {
      icon: 'forbidden' as const,
      title: `You can't open ${label.toLowerCase()}`,
      body:
        current.id === 'api-keys'
          ? 'API keys are managed by the owner and managers.'
          : current.id === 'devices'
            ? 'Devices are paired and removed by the owner and managers.'
          : "Your role in this business doesn't include this section. Ask an owner if you need access.",
      href: `${ws.base}${groups[0]?.items[0]?.path ?? ''}`,
      action: 'Open settings',
    };
  });

  const sheetOpen = $derived(page.state.sheet === 'settings-sections');
  function setSheet(open: boolean) {
    if (open && !sheetOpen) pushState('', { sheet: 'settings-sections' });
    else if (!open && sheetOpen) history.back();
  }
  // From the sheet, a section replaces the sheet's history entry, so Back
  // goes to the previous page rather than reopening the sheet.
  function navigateFromSheet(event: MouseEvent, href: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    void goto(href, { replaceState: true, state: {} });
  }
</script>

{#if !ws || !access}
  {@render children()}
{:else if (groups.length === 0 || !access.sections.general.read) && !(current?.id === 'assistant-usage' && readable)}
  <!-- Staff have no other settings, but they read their own assistant usage
       (brief §5.10), so that one page opens with the rail it shares. -->
  <StateNotice
    icon="forbidden"
    title="Settings are for owners and managers"
    body="Your role in this business doesn't include settings. Ask an owner if you need to change something."
    href={ws.tenant}
    action="Back to the business"
  />
{:else}
  <div
    class={['grid gap-x-8 2xl:gap-x-12', !fullWidth && 'xl:grid-cols-[14rem_minmax(0,1fr)]']}
    data-settings-shell
  >
    <aside class={fullWidth ? 'hidden' : 'hidden xl:block'}>
      <div class="sticky top-6 flex max-h-[calc(100dvh-3rem)] flex-col overflow-y-auto pb-6">
        <SettingsRail {groups} base={ws.base} active={current?.id ?? null} {essentials} {marks} />
      </div>
    </aside>

    <div class="flex min-w-0 flex-col">
      <div class={['mb-6', !fullWidth && 'xl:hidden']}>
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

      {#if current && !readable && notice}
        <StateNotice
          icon={notice.icon}
          title={notice.title}
          body={notice.body}
          href={notice.href}
          action={notice.action}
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
      <div class="min-h-0 overflow-y-auto pb-6">
        <SettingsRail
          {groups}
          base={ws.base}
          active={current?.id ?? null}
          {essentials}
          {marks}
          label="Settings sections"
          onNavigate={navigateFromSheet}
        />
      </div>
    </Sheet.Content>
  </Sheet.Root>
{/if}
