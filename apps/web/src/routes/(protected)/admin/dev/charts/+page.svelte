<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { PageHeader, SegmentedControl } from '@ocopus/ui';
  import FamilySection from '$lib/admin/chart-gallery/FamilySection.svelte';
  import {
    GALLERY_COMPONENT_COUNT,
    GALLERY_FAMILIES,
    GALLERY_VIEWS,
    galleryView,
  } from '$lib/admin/chart-gallery/families';
  import { publicEnv } from '$lib/env';

  /**
   * VIZ-7 chart gallery (charts plan §6): every `@ocopus/ui/charts`
   * component on sample data, by family, light and dark. Super admin only:
   * the admin layout 404s anyone else, and nothing here calls the API.
   * The view (`?view=both|light|dark`) sets the page theme while the
   * gallery is open and puts the user's own theme back on the way out, as
   * the kitchen display does.
   */
  const env = publicEnv();
  const view = $derived(galleryView(page.url.searchParams.get('view')));
  /** `?family=<id>` shows one family on its own (a link to share, and the perf runs). */
  const only = $derived(GALLERY_FAMILIES.find((f) => f.id === page.url.searchParams.get('family')));
  const shown = $derived(only ? [only] : GALLERY_FAMILIES);

  $effect(() => {
    const root = document.documentElement;
    const own = root.classList.contains('dark');
    root.classList.toggle('dark', view === 'dark');
    return () => root.classList.toggle('dark', own);
  });

  function setView(v: string) {
    const url = new URL(page.url);
    if (v === 'both') url.searchParams.delete('view');
    else url.searchParams.set('view', v);
    void goto(url, { replaceState: true, noScroll: true, keepFocus: true });
  }
</script>

<svelte:head><title>Chart gallery · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-10">
  <PageHeader
    title="Chart gallery"
    description={`All ${GALLERY_COMPONENT_COUNT} chart components on sample data, grouped by family, each with when to use it. Each family loads when you scroll to it. The rules and the chooser are in packages/ui/src/charts/GUIDE.md.`}
  >
    {#snippet actions()}
      <SegmentedControl options={GALLERY_VIEWS} value={view} onValueChange={setView} />
    {/snippet}
  </PageHeader>

  <nav aria-label="Families" class="-mt-4 flex flex-wrap gap-x-4 gap-y-1 text-sm">
    {#each GALLERY_FAMILIES as f (f.id)}
      <a
        class="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        href={only ? `?family=${f.id}` : `#${f.id}`}
        aria-current={only?.id === f.id ? 'page' : undefined}
      >
        {f.title}
      </a>
    {/each}
    {#if only}
      <a class="text-primary underline-offset-4 hover:underline" href="?">Every family</a>
    {/if}
  </nav>

  {#each shown as family (family.id)}
    <FamilySection {family} {view} />
  {/each}
</div>
