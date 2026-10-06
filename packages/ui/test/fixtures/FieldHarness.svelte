<script lang="ts">
  import { Checkbox, Field, Input, PasswordInput } from '../../src';

  let { error = '', required = false }: { error?: string; required?: boolean } = $props();
  let email = $state('');
  let password = $state('');
  let remember = $state(false);
</script>

<form>
  <Field.Root {required}>
    <Field.Label>Email</Field.Label>
    <Input type="email" bind:value={email} autocomplete="email" />
    <Field.Description>We never share it.</Field.Description>
    <Field.Error message={error} />
  </Field.Root>
  <Field.Root>
    <Field.Label>Password</Field.Label>
    <PasswordInput bind:value={password} />
  </Field.Root>
  <Field.Root orientation="horizontal">
    <Checkbox bind:checked={remember} />
    <Field.Label>Remember me</Field.Label>
  </Field.Root>
  <output data-testid="values">{email}|{password}|{remember}</output>
</form>
