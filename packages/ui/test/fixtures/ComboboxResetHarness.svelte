<script lang="ts">
  import { Button, Combobox, Field } from '../../src';

  /** An "add a line" picker that resets itself after each pick, plus an outside reset. */
  let pick = $state('');
  let zone = $state('Asia/Kolkata');
  let added = $state<string[]>([]);
  let searched = $state<string[]>([]);
</script>

<Field.Root>
  <Field.Label>Add ingredient</Field.Label>
  <Combobox
    bind:value={pick}
    options={[
      { value: 'milk', label: 'Milk' },
      { value: 'sugar', label: 'Sugar' },
    ].filter((o) => !added.includes(o.value))}
    onSearch={(q) => searched.push(q)}
    onValueChange={(v) => {
      if (!v) return;
      added.push(v);
      pick = '';
    }}
  />
</Field.Root>

<Field.Root>
  <Field.Label>Time zone</Field.Label>
  <Combobox
    bind:value={zone}
    options={[
      { value: 'Asia/Kolkata', label: 'Asia/Kolkata' },
      { value: 'Europe/London', label: 'Europe/London' },
    ]}
  />
</Field.Root>
<Button onclick={() => (zone = '')}>Clear zone</Button>
<Button onclick={() => (zone = 'Europe/London')}>London</Button>

<output data-testid="added">{added.join(',')}</output>
<output data-testid="searched">{searched.join(',')}</output>
