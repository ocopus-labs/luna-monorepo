<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import { Field } from '../field';
  import FileButton from '../file-button/FileButton.svelte';
  import Switch from '../switch/Switch.svelte';
  import TimeInput from '../time-input/TimeInput.svelte';
  import Textarea from './Textarea.svelte';

  const { Story } = defineMeta({
    title: 'Fields/Textarea, Switch, TimeInput, FileButton',
    tags: ['autodocs'],
  });
</script>

<Story name="Textarea with counter">
  {#snippet template()}
    <div class="max-w-md">
      <Field.Root>
        <Field.Label>Description</Field.Label>
        <Textarea maxlength={500} value="South Indian breakfast and filter coffee since 1998." />
        <Field.Description>Shown on receipts and your online menu.</Field.Description>
      </Field.Root>
    </div>
  {/snippet}
</Story>

<Story name="Switch">
  {#snippet template()}
    <div class="flex flex-col gap-4">
      <Field.Root orientation="horizontal">
        <Switch checked />
        <Field.Label>Collect GST</Field.Label>
      </Field.Root>
      <Field.Root orientation="horizontal" disabled>
        <Switch />
        <Field.Label>E-invoicing</Field.Label>
      </Field.Root>
    </div>
  {/snippet}
</Story>

<Story name="TimeInput">
  {#snippet template()}
    <Field.Root>
      <Field.Label>Opens at</Field.Label>
      <TimeInput value="09:30" />
    </Field.Root>
  {/snippet}
</Story>

<Story name="FileButton">
  {#snippet template()}
    <FileButton accept=".csv" onSelect={() => {}}>Upload a .csv file</FileButton>
  {/snippet}
</Story>
