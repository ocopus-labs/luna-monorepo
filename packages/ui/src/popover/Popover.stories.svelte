<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Button from '../button/Button.svelte';
  import { Field } from '../field';
  import Input from '../input/Input.svelte';
  import { Popover } from './index';

  const { Story } = defineMeta({ title: 'Overlays/Popover', tags: ['autodocs'] });
</script>

<Story name="Small form">
  {#snippet template()}
    <Popover.Root>
      <Popover.Trigger>
        {#snippet child({ props })}<Button {...props} variant="outline">Price range</Button
          >{/snippet}
      </Popover.Trigger>
      <Popover.Content aria-label="Filter by price">
        <div class="grid grid-cols-2 gap-3">
          <Field.Root><Field.Label>Min</Field.Label><Input inputmode="decimal" /></Field.Root>
          <Field.Root><Field.Label>Max</Field.Label><Input inputmode="decimal" /></Field.Root>
        </div>
      </Popover.Content>
    </Popover.Root>
  {/snippet}
</Story>
