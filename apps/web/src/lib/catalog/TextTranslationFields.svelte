<script lang="ts">
  import LanguageName from '$lib/i18n/LanguageName.svelte';
  import { slot } from '$lib/i18n/rich';
  import { m } from '@ocopus/i18n/messages';
  import { Field, Input, Textarea } from '@ocopus/ui';
  import type { MenuTextTranslationsDraft } from '@ocopus/validation';

  /**
   * The multilingual menu (i18n PR 4, plan §5): a name (and, with
   * `description`, a description) in Hindi and Marathi for an item or a
   * category. Blank = the stored English shows everywhere (guest pages, KOT,
   * KDS). Each field carries its `lang`, so the keyboard and a screen reader
   * use Devanagari. Never priced: only names and descriptions.
   */
  interface Props {
    value: MenuTextTranslationsDraft | undefined;
    nameMax: number;
    descriptionMax?: number;
    /** Show the description fields. */
    description?: boolean;
    /** Field errors under `translations` (`'hi.name'`). */
    errors?: Record<string, string>;
    disabled?: boolean;
  }

  let {
    value = $bindable(),
    nameMax,
    descriptionMax = 500,
    description = false,
    errors = {},
    disabled = false,
  }: Props = $props();

  const LANGS = ['hi', 'mr'] as const;

  function entry(locale: (typeof LANGS)[number]) {
    return value?.[locale] ?? { name: '', description: '' };
  }

  /**
   * CQ-20 (V-36): the placeholder names the language and says it's
   * optional. It used to show the English, which looked like a translation
   * already filled in.
   */
  const namePlaceholder = (locale: (typeof LANGS)[number]) =>
    locale === 'hi' ? m.catalog_tr_name_placeholder_hi() : m.catalog_tr_name_placeholder_mr();
  const descriptionPlaceholder = (locale: (typeof LANGS)[number]) =>
    locale === 'hi'
      ? m.catalog_tr_description_placeholder_hi()
      : m.catalog_tr_description_placeholder_mr();

  function set(locale: (typeof LANGS)[number], key: 'name' | 'description', text: string) {
    const current = entry(locale);
    value = {
      ...value,
      [locale]: { name: current.name ?? '', description: current.description ?? '', [key]: text },
    };
  }
</script>

<!-- Side by side when its own column is wide (item page), stacked in a sheet. -->
<div class="@container">
  <div class="grid gap-6 @xl:grid-cols-2">
    {#each LANGS as locale (locale)}
      <div class="flex flex-col gap-4" data-testid={`translation-${locale}`}>
        <Field.Root invalid={!!errors[`${locale}.name`]} data-field={`translations.${locale}.name`}>
          <Field.Label
            ><LanguageName
              text={m.catalog_tr_name({ language: slot('language') })}
              {locale}
            /></Field.Label
          >
          <Input
            lang={locale}
            bind:value={() => entry(locale).name ?? '', (v) => set(locale, 'name', v)}
            maxlength={nameMax}
            placeholder={namePlaceholder(locale)}
            autocomplete="off"
            {disabled}
          />
          {#if errors[`${locale}.name`]}<Field.Error>{errors[`${locale}.name`]}</Field.Error>{/if}
        </Field.Root>
        {#if description}
          <Field.Root
            invalid={!!errors[`${locale}.description`]}
            data-field={`translations.${locale}.description`}
          >
            <Field.Label
              ><LanguageName
                text={m.catalog_tr_description({ language: slot('language') })}
                {locale}
              /></Field.Label
            >
            <Textarea
              lang={locale}
              bind:value={
                () => entry(locale).description ?? '', (v) => set(locale, 'description', v)
              }
              rows={2}
              maxlength={descriptionMax}
              placeholder={descriptionPlaceholder(locale)}
              {disabled}
            />
            {#if errors[`${locale}.description`]}<Field.Error
                >{errors[`${locale}.description`]}</Field.Error
              >{/if}
          </Field.Root>
        {/if}
      </div>
    {/each}
  </div>
</div>
