<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Label } from 'bits-ui';
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';
  import { getFieldContext } from './context';

  interface Props {
    /** Defaults to the enclosing field's control id. */
    for?: string;
    class?: string;
    children?: Snippet;
  }

  let { for: htmlFor, class: className, children }: Props = $props();
  const field = getFieldContext();
</script>

<Label.Root
  id={field?.labelId}
  for={htmlFor ?? field?.controlId}
  class={cn(
    'text-sm leading-5 font-medium text-foreground select-none',
    'group-data-disabled/field:cursor-not-allowed group-data-disabled/field:opacity-60',
    // Beside a checkbox or switch the label takes the rest of the row and
    // wraps there, instead of dropping under the control.
    'group-data-[orientation=horizontal]/field:min-w-0 group-data-[orientation=horizontal]/field:flex-1',
    className,
  )}
>
  {@render children?.()}
  {#if field?.required}
    <span class="text-destructive" aria-hidden="true">*</span>
    <span class="sr-only">{m.ui_field_required()}</span>
  {/if}
</Label.Root>
