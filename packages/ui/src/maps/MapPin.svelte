<script lang="ts">
  import { cn } from '../utils';
  import { PIN_CLASSES } from './markers';

  /** Our map pin in markup (decorative), e.g. over a static preview's centre. */
  let { class: className }: { class?: string } = $props();
</script>

<span aria-hidden="true" class={cn(PIN_CLASSES.root, className)}>
  <span class={PIN_CLASSES.head}></span>
  <span class={PIN_CLASSES.dot}></span>
</span>
