<script lang="ts">
  import type { AppMode } from '@ocopus/domain/browser';
  import { Button } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { personalModes, suggestedMode } from '$lib/device/mode';
  import ModePicker from '$lib/device/ModePicker.svelte';
  import { deviceProfile } from '$lib/device/profile.svelte';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import AppFrame from '$lib/shell/AppFrame.svelte';
  import Brand from '$lib/shell/Brand.svelte';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;
  const modes = $derived(personalModes(data.roles));
  let chosen = $state<AppMode | null>(null);
  const value = $derived(chosen ?? deviceProfile.personal?.mode ?? suggestedMode(data.roles));
  let saving = $state(false);

  async function next() {
    saving = true;
    try {
      deviceProfile.setPersonal(data.user.id, { mode: value });
      await goto('/start', { replaceState: true });
    } finally {
      saving = false;
    }
  }
</script>

<svelte:head><title>{m.device_setup_page_title({ app: appName })}</title></svelte:head>

<AppFrame class="px-6 py-6 sm:px-10 sm:py-8">
  <Brand name={appName} />
  <main class="flex flex-1 items-start justify-center pt-10 pb-6 sm:items-center sm:pt-0">
    <section aria-labelledby="mode-title" class="flex w-full max-w-md flex-col gap-6">
      <div class="flex flex-col gap-2">
        <h1
          id="mode-title"
          class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-balance text-foreground"
        >
          {m.device_setup_title({ app: appName })}
        </h1>
        <p id="mode-lead" class="text-sm leading-6 text-pretty text-muted-foreground">
          {m.device_setup_lead()}
        </p>
      </div>
      <ModePicker
        {modes}
        {value}
        onValueChange={(next) => (chosen = next)}
        aria-labelledby="mode-title"
        aria-describedby="mode-lead"
      />
      <div class="flex flex-col gap-3">
        <Button size="lg" block loading={saving} onclick={next}>{m.device_setup_continue()}</Button>
        <p class="text-[0.8125rem] leading-5 text-muted-foreground">
          <RichText text={m.device_setup_shared_hint({ link: slot('link') })}
            >{#snippet part()}<a
                href="/pair"
                class="font-medium text-primary underline-offset-4 hover:underline"
                >{m.device_setup_pair_link()}</a
              >{/snippet}</RichText
          >
        </p>
      </div>
    </section>
  </main>
</AppFrame>
