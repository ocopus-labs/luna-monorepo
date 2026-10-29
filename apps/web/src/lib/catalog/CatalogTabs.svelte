<script lang="ts">
  import { page } from '$app/state';
  import { PageTabs } from '@ocopus/ui';
  import type { CatalogPage } from './access';
  import { m } from '@ocopus/i18n/messages';
  import { noun } from '@ocopus/i18n/nouns';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
   * The catalog's own sections (items / categories / options / POS layout)
   * as the shared `PageTabs`, rendered in each list page's `PageHeader`
   * `tabs` slot (UI-4b), so every tab has its own title and actions.
   */
  let { catalog, counts = {} }: { catalog: CatalogPage; counts?: { categories?: number | null } } =
    $props();
  const vertical = $derived(businessVertical());

  const current = $derived(page.url.pathname.replace(/\/+$/, ''));
  const modifiersHref = $derived(`${catalog.base}/modifiers`);
  const tabs = $derived(
    [
      { href: `${catalog.base}/items`, label: noun('catalogItems', vertical), show: true },
      {
        href: `${catalog.base}/categories`,
        label: m.catalog_tab_categories(),
        count: counts.categories ?? null,
        show: true,
      },
      {
        // QA CAT-4: a shop sells sizes and colours (variants), not modifier
        // groups; the tab stays while its page is open (a deep link).
        href: modifiersHref,
        label: m.catalog_tab_modifiers(),
        show:
          catalog.access.modifierLibrary && (vertical !== 'retail' || current === modifiersHref),
      },
      {
        href: `${catalog.base}/pos-layout`,
        label: m.catalog_tab_pos_layout(),
        show: catalog.access.posLayout,
      },
    ]
      .filter((t) => t.show)
      .map(({ show: _show, ...t }) => ({ ...t, current: current === t.href })),
  );
</script>

<div class="border-b"><PageTabs label={m.catalog_sections_label({ vertical })} {tabs} /></div>
