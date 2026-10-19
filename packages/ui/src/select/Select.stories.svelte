<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import { Field } from '../field';
  import Combobox from '../combobox/Combobox.svelte';
  import Select from './Select.svelte';

  const { Story } = defineMeta({ title: 'Fields/Select and Combobox', tags: ['autodocs'] });
  const states = [
    { value: '29', label: 'Karnataka' },
    { value: '27', label: 'Maharashtra' },
    { value: '33', label: 'Tamil Nadu' },
    { value: '07', label: 'Delhi' },
  ];
  const zones = ['Asia/Kolkata', 'Asia/Dubai', 'Europe/London', 'America/New_York'].map((z) => ({
    value: z,
    label: z.replace('_', ' '),
  }));
</script>

<Story name="Select">
  {#snippet template()}
    <div class="max-w-sm">
      <Field.Root>
        <Field.Label>State or union territory</Field.Label>
        <Select options={states} placeholder="Choose a state…" />
      </Field.Root>
    </div>
  {/snippet}
</Story>

<Story name="Language picker">
  {#snippet template()}
    <div class="max-w-sm">
      <Field.Root>
        <Field.Label>App language</Field.Label>
        <Select
          value="mr"
          options={[
            { value: 'business', label: 'Business default', hint: 'Now मराठी', hintLang: 'mr' },
            { value: 'en', label: 'English', lang: 'en' },
            { value: 'hi', label: 'हिन्दी', lang: 'hi' },
            { value: 'mr', label: 'मराठी', lang: 'mr' },
          ]}
        />
      </Field.Root>
    </div>
  {/snippet}
</Story>

<Story name="Combobox">
  {#snippet template()}
    <div class="max-w-sm">
      <Field.Root>
        <Field.Label>Time zone</Field.Label>
        <Combobox options={zones} value="Asia/Kolkata" />
      </Field.Root>
    </div>
  {/snippet}
</Story>
