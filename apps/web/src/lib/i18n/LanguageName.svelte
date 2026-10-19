<script lang="ts">
  import { LOCALE_NAMES, type LunaLocale } from '@ocopus/i18n';
  import RichText from './RichText.svelte';

  /**
   * A sentence that names a language in its own script ("Name in मराठी"):
   * the name is a `lang` span, so a screen reader switches voice for it
   * (WCAG 3.1.2). `text` is the message rendered with `slot('language')`.
   */
  let { text, locale }: { text: string; locale: LunaLocale } = $props();
</script>

<RichText {text}>
  {#snippet part()}<span lang={locale}>{LOCALE_NAMES[locale].native}</span>{/snippet}
</RichText>
