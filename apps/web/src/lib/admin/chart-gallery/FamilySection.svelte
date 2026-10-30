<script lang="ts">
  import type { Component } from 'svelte';
  import { Section, Skeleton } from '@ocopus/ui';
  import type { GalleryFamily, GalleryView } from './families';

  /**
   * One family of the chart gallery. Its chunk (the samples and the chart
   * components, which in turn load their engine parts) is imported only when
   * the section comes near the viewport, so the gallery shows each family's
   * own loading, as a dashboard section would. Until then, and while it
   * loads, a skeleton the shape of its items holds the room.
   */
  interface Props {
    family: GalleryFamily;
    view: GalleryView;
  }

  let { family, view }: Props = $props();

  let host = $state<HTMLElement | null>(null);
  let Family = $state<Component<{ view: GalleryView }> | null>(null);
  let failed = $state<string | null>(null);
  let started = false;

  async function load() {
    started = true;
    failed = null;
    try {
      Family = (await family.load()).default;
    } catch (e) {
      started = false;
      failed = e instanceof Error ? e.message : 'The family could not be loaded.';
    }
  }

  $effect(() => {
    if (!host || started) return;
    const seen = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !started) {
          seen.disconnect();
          void load();
        }
      },
      { rootMargin: '400px 0px' },
    );
    seen.observe(host);
    return () => seen.disconnect();
  });
</script>

<div bind:this={host} class="scroll-mt-6" id={family.id}>
  <Section
    title={family.title}
    count={`${family.components.length} · ${family.release}`}
    description={`Engine parts: ${family.parts}.`}
    loading={!Family && !failed}
    error={failed ? { message: failed, onRetry: () => void load() } : null}
  >
    {#if Family}
      <div class="flex flex-col gap-6"><Family {view} /></div>
    {:else}
      <div class="flex flex-col gap-6" aria-hidden="true">
        {#each family.components as c (c.name)}
          <div class="flex flex-col gap-3 border-t border-border pt-5">
            <Skeleton class="h-4 w-40" />
            <Skeleton class="h-3 w-80 max-w-full" />
            <div class={view === 'both' ? 'grid gap-4 lg:grid-cols-2' : 'grid gap-4'}>
              <Skeleton class="h-56 w-full rounded-lg" />
              {#if view === 'both'}<Skeleton class="h-56 w-full rounded-lg" />{/if}
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </Section>
</div>
