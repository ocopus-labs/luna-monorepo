<script module lang="ts">
  import Icon from '../icons/Icon.svelte';
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Button from './Button.svelte';

  const { Story } = defineMeta({
    title: 'Actions/Button',
    component: Button,
    tags: ['autodocs'],
    args: { variant: 'primary', size: 'md', loading: false, disabled: false },
    argTypes: {
      variant: {
        control: 'select',
        options: ['primary', 'secondary', 'outline', 'ghost', 'destructive', 'link'],
      },
      size: { control: 'select', options: ['sm', 'md', 'lg', 'touch'] },
    },
  });
</script>

<Story name="Playground">
  {#snippet template(args)}
    <Button {...args}>Save changes</Button>
  {/snippet}
</Story>

<Story name="Variants">
  {#snippet template()}
    <div class="flex flex-wrap items-center gap-3">
      <Button>Primary</Button>
      <Button variant="secondary">Secondary</Button>
      <Button variant="outline">Outline</Button>
      <Button variant="ghost">Ghost</Button>
      <Button variant="destructive">Delete</Button>
      <Button variant="link">Link</Button>
    </div>
  {/snippet}
</Story>

<Story name="Sizes and states">
  {#snippet template()}
    <div class="flex flex-wrap items-center gap-3">
      <Button size="sm">Small (44 px target)</Button>
      <Button>Medium</Button>
      <Button size="lg">Large</Button>
      <Button size="touch"><Icon name="plus" /> POS touch</Button>
      <Button loading>Saving</Button>
      <Button disabled>Disabled</Button>
      <Button href="/orders" variant="outline">Link button</Button>
    </div>
  {/snippet}
</Story>
