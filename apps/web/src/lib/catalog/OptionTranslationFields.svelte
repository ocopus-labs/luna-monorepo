<script lang="ts">
  import LanguageName from '$lib/i18n/LanguageName.svelte';
  import { slot } from '$lib/i18n/rich';
  import { LOCALE_NAMES } from '@ocopus/i18n';
  import { m } from '@ocopus/i18n/messages';
  import { Field, Input } from '@ocopus/ui';
  import type { OptionDraft } from '@ocopus/validation';
  import { rowKey } from './row-key';

  /**
   * Option names in Hindi and Marathi (i18n PR 4): one row per option of the
   * given lists (sizes, add-ons, a group's choices), the English name beside
   * a field per language. Blank = the English shows. The options are the
   * editor's draft rows, edited in place, so a reorder or a new row above is
   * reflected at once.
   */
  interface Props {
    lists: { label: string; options: OptionDraft[] }[];
    disabled?: boolean;
  }

  let { lists, disabled = false }: Props = $props();

  const LANGS = ['hi', 'mr'] as const;

  function set(option: OptionDraft, locale: (typeof LANGS)[number], text: string) {
    option.translations = { ...option.translations, [locale]: text };
  }

  const rows = $derived(
    lists.flatMap((l) => l.options.map((o, i) => ({ list: l.label, option: o, i }))),
  );
</script>

{#if rows.length > 0}
  <div class="@container flex flex-col" data-testid="option-translations">
    <div
      class="hidden gap-3 pb-1 text-xs font-medium text-muted-foreground @lg:flex"
      aria-hidden="true"
    >
      <span class="w-40 shrink-0">{m.catalog_tr_option_col()}</span>
      {#each LANGS as locale (locale)}
        <span class="min-w-0 flex-1" lang={locale}>{LOCALE_NAMES[locale].native}</span>
      {/each}
    </div>
    <ul class="divide-y divide-border">
      {#each rows as row (rowKey(row.option))}
        {@const english =
          row.option.name.trim() || m.catalog_tr_option_unnamed({ number: row.i + 1 })}
        <li class="flex flex-col gap-2 py-2 @lg:flex-row @lg:items-center @lg:gap-3">
          <p class="shrink-0 text-sm @lg:w-40">
            <span class="font-medium">{english}</span>
            <span class="block text-xs text-muted-foreground">{row.list}</span>
          </p>
          {#each LANGS as locale (locale)}
            {@const language = LOCALE_NAMES[locale].native}
            <Field.Root class="min-w-0 flex-1 gap-1">
              <Field.Label class="sr-only"
                ><LanguageName
                  text={m.catalog_tr_option_name({ option: english, language: slot('language') })}
                  {locale}
                /></Field.Label
              >
              <Input
                lang={locale}
                bind:value={
                  () => row.option.translations?.[locale] ?? '', (v) => set(row.option, locale, v)
                }
                maxlength={100}
                placeholder={language}
                autocomplete="off"
                {disabled}
              />
            </Field.Root>
          {/each}
        </li>
      {/each}
    </ul>
  </div>
{/if}
