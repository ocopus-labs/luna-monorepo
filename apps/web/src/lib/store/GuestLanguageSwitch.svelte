<script lang="ts">
  import { LOCALE_NAMES, type LunaLocale } from '@ocopus/i18n';
  import { m } from '@ocopus/i18n/messages';
  import { Button, DropdownMenu, Icon, cn } from '@ocopus/ui';
  import { i18n } from '$lib/i18n/locale.svelte';

  /**
   * The guest pages' language switch (i18n PR 4): the languages the business
   * offers, each named in its own script so a guest who can't read the
   * current one still finds theirs (WCAG 3.1.2: each carries its `lang`).
   * Applies at once, with no reload, and is remembered on this device. Shown
   * only when the business offers more than one language.
   */
  interface Props {
    languages: readonly LunaLocale[];
    /** `dark`: on the business's dark header (default); `light`: on a page surface (the hub, CX3). */
    tone?: 'dark' | 'light';
    class?: string;
  }

  let { languages, tone = 'dark', class: className }: Props = $props();

  const current = $derived(i18n.locale);
</script>

{#if languages.length > 1}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <Button
          {...props}
          variant="ghost"
          size="md"
          data-testid="guest-language"
          class={cn(
            'shrink-0 gap-1 rounded-xl px-2.5 font-medium',
            tone === 'dark'
              ? 'text-background/85 hover:bg-background/10 hover:text-background dark:text-muted-foreground dark:hover:bg-background/40 dark:hover:text-foreground'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            className,
          )}
        >
          <!-- Narrow phones: the short code, so the business name keeps its room (CX2). -->
          <!-- The name is "Language: " + what shows (WCAG 2.5.3: the visible words are in it). -->
          <span class="sr-only">{m.store_language_label({ language: '' })}</span>
          <span lang={current} class="hidden sm:inline">{LOCALE_NAMES[current].native}</span>
          <span lang={current} class="uppercase sm:hidden">{current}</span>
          <Icon name="chevron-down" size={16} />
        </Button>
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content align="end">
      {#each languages as language (language)}
        <DropdownMenu.CheckboxItem
          checked={language === current}
          onCheckedChange={() => i18n.chooseGuest(language)}
        >
          <span lang={language}>{LOCALE_NAMES[language].native}</span>
        </DropdownMenu.CheckboxItem>
      {/each}
    </DropdownMenu.Content>
  </DropdownMenu.Root>
{/if}
