<script lang="ts">
  import { cn } from '../utils';
  import { badgeVariants, type BadgeTone } from './variants';

  /**
   * A status pill with a dot. Pass the label from the domain status maps and
   * the tone for that status; colour is never the only signal (the label is
   * always visible).
   */
  interface Props {
    tone: Exclude<BadgeTone, 'outline'>;
    label: string;
    class?: string;
  }

  let { tone, label, class: className }: Props = $props();
</script>

<span class={cn(badgeVariants({ tone }), className)}>
  <span class="size-1.5 rounded-full bg-current" aria-hidden="true"></span>
  {label}
</span>
