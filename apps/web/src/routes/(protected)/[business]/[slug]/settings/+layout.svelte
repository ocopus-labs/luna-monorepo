<script lang="ts">
  import { launchEssentials, type Essential } from '@ocopus/client-core';
  import { printsFssai } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon, PageEmpty, PageHeader, Sheet } from '@ocopus/ui';
  import { goto, pushState } from '$app/navigation';
  import { page } from '$app/state';
  import SettingsRail from '$lib/settings/SettingsRail.svelte';
  import { verticalOf } from '@ocopus/domain/browser';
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

  const groups = $derived(access && ctx ? visibleRail(access, verticalOf(ctx.business.type)) : []);
  const current = $derived(ws ? activeSection(page.url.pathname, ws.base) : null);
  // The rail's own label (vertical-aware), e.g. "UPI payments" for a shop.
  const currentLabel = $derived(
    current
      ? (groups.flatMap((g) => g.items).find((i) => i.id === current.id)?.label ?? current.label)
      : '',
  );
  const readable = $derived(!!current && !!access?.sections[current.id].read);
  // An editor with its own live preview (Guest pages, GC3) needs the width:
  // its section list moves into the "Settings · …" sheet at every size.
  // RX-16: the import wizard has its own step list beside its page.
  const fullWidth = $derived(
    (current?.id === 'guest-pages' || current?.id === 'import') && readable,
  );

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
      // CQ-16: food businesses print their FSSAI number on every bill.
      fssaiNumber: printsFssai(business.data.type) ? business.data.fssaiNumber : undefined,
      vertical: verticalOf(business.data.type),
    });
  });
  const ESSENTIAL_SECTION: Record<Essential['id'], SettingsSectionId> = {
    gateway: 'credentials',
    tax: 'tax',
    hours: 'hours',
    serviceCharge: 'tax',
    onlineStore: 'online-ordering',
    fssai: 'general',
  };
  const marks = $derived.by(() => {
    const out: Partial<Record<SettingsSectionId, 'ready' | 'attention'>> = {};
    for (const e of essentials) {
      const id = ESSENTIAL_SECTION[e.id];
      // CQ-17b: an unset choice isn't a gap; it gets no mark.
      if (!e.ready && e.optional) continue;
      if (!e.ready) out[id] = 'attention';
      else if (out[id] !== 'attention') out[id] = 'ready';
    }
    return out;
  });

  // Why the current section can't be opened, in words (SET-FR-01/03).
  const notice = $derived.by(() => {
    if (!ws || !access || !current || readable) return null;
    const reason = access.sections[current.id].reason;
    const label = currentLabel;
    if (reason === 'feature_disabled' || reason === 'feature_unavailable_for_type') {
      return {
        kind: 'locked' as const,
        title: m.settings_layout_off_title({ section: label }),
        body: access.sections.features.write
          ? m.settings_layout_off_body_owner()
          : m.settings_layout_off_body_other(),
        href: access.sections.features.read ? `${ws.base}/features` : null,
        action: m.settings_layout_open_features(),
      };
    }
    if (reason === 'plan') {
      return {
        kind: 'locked' as const,
        title: m.settings_layout_plan_title({ section: label }),
        body: access.isOwner
          ? m.settings_layout_plan_body_owner()
          : m.settings_layout_plan_body_other(),
        href: access.isOwner ? `${ws.base}/billing` : null,
        action: m.settings_see_plans(),
      };
    }
    // Restricted: who can open it, no action (archetypes.md §5); the rail
    // beside it is the way on.
    return {
      kind: 'restricted' as const,
      title: m.settings_layout_forbidden_title({ section: label.toLowerCase() }),
      body:
        current.id === 'api-keys'
          ? m.settings_api_keys_role_only()
          : current.id === 'devices'
            ? m.settings_layout_forbidden_devices()
            : m.settings_layout_forbidden_role(),
      href: null,
      action: '',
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
  <div class="flex flex-col gap-10">
    <PageHeader title={m.nav_settings()} />
    <PageEmpty
      kind="restricted"
      title={m.settings_layout_staff_title()}
      description={m.settings_layout_staff_body()}
    />
  </div>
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
            <span>{m.nav_settings()}</span>
            {#if current}
              <span class="text-muted-foreground" aria-hidden="true">·</span>
              <span>{currentLabel}</span>
            {/if}
          </span>
          <Icon name="chevron-down" size={16} />
        </Button>
      </div>

      {#if current && !readable && notice}
        <div class="flex flex-col gap-10" data-settings-gate={notice.kind}>
          <PageHeader title={currentLabel} />
          <PageEmpty
            kind={notice.kind}
            title={notice.title}
            description={notice.body}
            action={notice.href ? { label: notice.action, href: notice.href } : null}
          />
        </div>
      {:else}
        {@render children()}
      {/if}
    </div>
  </div>

  <Sheet.Root bind:open={() => sheetOpen, setSheet}>
    <Sheet.Content side="bottom" class="gap-4 px-3 pt-4">
      <Sheet.Header class="px-2 pr-12">
        <Sheet.Title>{m.nav_settings()}</Sheet.Title>
        <Sheet.Description>{ws.name}</Sheet.Description>
      </Sheet.Header>
      <div class="min-h-0 overflow-y-auto pb-6">
        <SettingsRail
          {groups}
          base={ws.base}
          active={current?.id ?? null}
          {essentials}
          {marks}
          label={m.settings_layout_sections()}
          onNavigate={navigateFromSheet}
        />
      </div>
    </Sheet.Content>
  </Sheet.Root>
{/if}
