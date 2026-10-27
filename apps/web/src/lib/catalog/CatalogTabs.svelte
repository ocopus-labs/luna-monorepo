<script lang="ts">
  import { page } from '$app/state';
  import type { CatalogPage } from './access';
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
   * The catalog's own sections (Square's item library / categories /
   * modifiers split): link tabs under the page title, one hairline under
   * the row, the current one marked with `aria-current="page"` and an ink
   * underline. They scroll sideways on a phone rather than wrapping.
   */
  let { catalog }: { catalog: CatalogPage } = $props();
  const vertical = $derived(businessVertical());

  const current = $derived(page.url.pathname.replace(/\/+$/, ''));
  const modifiersHref = $derived(`${catalog.base}/modifiers`);
  const tabs = $derived(
    [
      { href: `${catalog.base}/items`, label: m.catalog_tab_items(), show: true },
      { href: `${catalog.base}/categories`, label: m.catalog_tab_categories(), show: true },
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
    ].filter((t) => t.show),
  );
</script>

<nav
  aria-label={m.catalog_sections_label({ vertical })}
  class="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0"
>
  <ul class="flex min-w-max gap-6 border-b">
    {#each tabs as tab (tab.href)}
      {@const active = current === tab.href}
      <li>
        <a
          href={tab.href}
          aria-current={active ? 'page' : undefined}
          class="relative -mb-px flex h-11 items-center border-b-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring {active
            ? 'border-foreground text-foreground'
            : 'border-transparent text-muted-foreground hover:text-foreground'}"
        >
          {tab.label}
        </a>
      </li>
    {/each}
  </ul>
</nav>
