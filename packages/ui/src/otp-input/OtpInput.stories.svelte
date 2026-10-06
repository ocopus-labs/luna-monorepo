<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import { Field } from '../field';
  import OtpInput from './OtpInput.svelte';

  const { Story } = defineMeta({ title: 'Fields/OtpInput', tags: ['autodocs'] });
</script>

<Story name="Default">
  {#snippet template()}
    <Field.Root>
      <Field.Label>Verification code</Field.Label>
      <OtpInput />
      <Field.Description>We sent it to asha@example.in. It expires in 5 minutes.</Field.Description>
    </Field.Root>
  {/snippet}
</Story>

<Story name="Invalid">
  {#snippet template()}
    <Field.Root>
      <Field.Label>Verification code</Field.Label>
      <OtpInput value="123456" />
      <Field.Error message="That code isn't right. Check the latest email and try again." />
    </Field.Root>
  {/snippet}
</Story>
