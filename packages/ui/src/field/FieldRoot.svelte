<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLAttributes } from 'svelte/elements';
  import { untrack } from 'svelte';
  import { cn } from '../utils';
  import { setFieldContext } from './context';

  interface Props extends HTMLAttributes<HTMLDivElement> {
    /** Marks the control invalid; also true while a `Field.Error` is rendered. */
    invalid?: boolean;
    required?: boolean;
    disabled?: boolean;
    /** Use a caller-chosen control id (e.g. to match a server error path). */
    controlId?: string;
    /** `horizontal` puts a checkbox or switch beside its label. */
    orientation?: 'vertical' | 'horizontal';
    children?: Snippet;
  }

  let {
    invalid = false,
    required = false,
    disabled = false,
    controlId,
    orientation = 'vertical',
    class: className,
    children,
    ...rest
  }: Props = $props();

  const uid = $props.id();
  let descriptions = $state(0);
  let errors = $state(0);

  const labelId = `${uid}-label`;
  const descriptionId = `${uid}-description`;
  const errorId = `${uid}-error`;

  setFieldContext({
    get controlId() {
      return controlId ?? `${uid}-control`;
    },
    labelId,
    descriptionId,
    errorId,
    get invalid() {
      return invalid || errors > 0;
    },
    get required() {
      return required;
    },
    get disabled() {
      return disabled;
    },
    get describedBy() {
      const ids = [descriptions > 0 && descriptionId, errors > 0 && errorId].filter(Boolean);
      return ids.length ? ids.join(' ') : undefined;
    },
    // Called from the children's effects: untracked, so registering doesn't
    // make the caller's effect depend on (and re-run for) the counters.
    registerDescription() {
      untrack(() => (descriptions += 1));
      return () => untrack(() => (descriptions -= 1));
    },
    registerError() {
      untrack(() => (errors += 1));
      return () => untrack(() => (errors -= 1));
    },
  });
</script>

<div
  role="group"
  data-invalid={invalid || errors > 0 || undefined}
  data-disabled={disabled || undefined}
  data-orientation={orientation}
  class={cn(
    'group/field flex gap-1.5',
    orientation === 'horizontal' ? 'flex-row flex-wrap items-start gap-x-3' : 'flex-col',
    className,
  )}
  {...rest}
>
  {@render children?.()}
</div>
