<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { Field, Select, toast } from '@ocopus/ui';
  import FormAlert from '$lib/auth/FormAlert.svelte';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { chooseLanguage, currentLanguageChoice, languageOptions } from './language.svelte';

  /**
   * The account's language (i18n-plan §3.2): saved to `User.preferences`, so
   * it follows the person to every device, and applied here at once. A
   * shared device's own language (Account › This device) still wins there.
   * "Business default" stores no language (null), so each business's staff
   * language applies (i18n PR 5). The user menu offers the same choice.
   */
  const queryClient = useQueryClient();
  const options = $derived(languageOptions());
  let saving = $state(false);
  let failure = $state<string | null>(null);

  async function choose(value: string) {
    if (value === currentLanguageChoice()) return;
    saving = true;
    failure = null;
    failure = await chooseLanguage(value, queryClient);
    saving = false;
    if (!failure) toast.success(m.account_language_saved());
  }
</script>

<div class="flex flex-col gap-4">
  <FormAlert message={failure} />
  <Field.Root disabled={saving} class="max-w-md">
    <Field.Label>{m.account_language_label()}</Field.Label>
    <Select {options} value={currentLanguageChoice()} onValueChange={choose} />
    <Field.Description>
      {i18n.deviceOverride
        ? m.account_language_device_wins()
        : i18n.userLocale
          ? m.account_language_hint()
          : m.account_language_follow_hint()}
    </Field.Description>
  </Field.Root>
</div>
