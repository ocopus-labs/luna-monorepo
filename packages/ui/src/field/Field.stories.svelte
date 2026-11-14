<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import { Field } from './index';
  import Input from '../input/Input.svelte';
  import PasswordInput from '../password-input/PasswordInput.svelte';
  import Checkbox from '../checkbox/Checkbox.svelte';

  const { Story } = defineMeta({ title: 'Fields/Field', tags: ['autodocs'] });
</script>

<Story name="Input">
  {#snippet template()}
    <div class="max-w-sm">
      <Field.Root required>
        <Field.Label>Business email</Field.Label>
        <Input type="email" placeholder="you@yourbusiness.in" autocomplete="email" />
        <Field.Description>Receipts and invoices go here.</Field.Description>
      </Field.Root>
    </div>
  {/snippet}
</Story>

<Story name="With error">
  {#snippet template()}
    <div class="max-w-sm">
      <Field.Root>
        <Field.Label>GSTIN</Field.Label>
        <Input value="29ABCDE1234" />
        <Field.Error message="Enter a 15-character GSTIN" />
      </Field.Root>
    </div>
  {/snippet}
</Story>

<Story name="Password">
  {#snippet template()}
    <div class="max-w-sm">
      <Field.Root>
        <Field.Label>Password</Field.Label>
        <PasswordInput value="correct horse" />
      </Field.Root>
    </div>
  {/snippet}
</Story>

<Story name="Checkbox">
  {#snippet template()}
    <div class="flex flex-col gap-4">
      <Field.Root orientation="horizontal">
        <Checkbox checked />
        <Field.Label>Keep me signed in</Field.Label>
      </Field.Root>
      <Field.Root orientation="horizontal" disabled>
        <Checkbox />
        <Field.Label>Disabled option</Field.Label>
      </Field.Root>
    </div>
  {/snippet}
</Story>
