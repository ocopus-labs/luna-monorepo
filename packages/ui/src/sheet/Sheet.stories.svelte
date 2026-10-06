<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import { Sheet } from './index';
  import Button from '../button/Button.svelte';

  const { Story } = defineMeta({
    title: 'Overlays/Sheet',
    component: Sheet.Content,
    tags: ['autodocs'],
    args: { side: 'right' },
    argTypes: { side: { control: 'inline-radio', options: ['left', 'right', 'bottom'] } },
  });
</script>

<Story name="Sides">
  {#snippet template(args)}
    <Sheet.Root>
      <Sheet.Trigger>
        {#snippet child({ props })}<Button variant="outline" {...props}>Open sheet</Button
          >{/snippet}
      </Sheet.Trigger>
      <Sheet.Content side={args.side}>
        <Sheet.Header>
          <Sheet.Title>Filters</Sheet.Title>
          <Sheet.Description>Narrow the list.</Sheet.Description>
        </Sheet.Header>
      </Sheet.Content>
    </Sheet.Root>
  {/snippet}
</Story>
