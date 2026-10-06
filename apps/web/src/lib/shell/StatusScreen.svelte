<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Icon, type IconName } from '@ocopus/ui';

  /** A full-page status screen (errors, context outcomes, maintenance). */
  interface Props {
    title: string;
    message?: string | null;
    code?: number | string | null;
    icon?: IconName;
    actions?: Snippet;
    children?: Snippet;
  }

  let { title, message, code, icon, actions, children }: Props = $props();
</script>

<main class="flex min-h-dvh items-center justify-center bg-background px-6 py-16">
  <div class="flex w-full max-w-md flex-col items-center gap-4 text-center">
    {#if icon}
      <div
        class="flex size-14 items-center justify-center rounded-full bg-muted text-muted-foreground"
      >
        <Icon name={icon} variant="duotone" size={24} class="size-7" />
      </div>
    {:else if code}
      <p class="text-sm font-semibold tracking-wide text-primary">{code}</p>
    {/if}
    <h1 class="text-2xl font-semibold text-foreground">{title}</h1>
    {#if message}<p class="text-muted-foreground">{message}</p>{/if}
    {@render children?.()}
    {#if actions}<div class="mt-2 flex flex-wrap justify-center gap-3">
        {@render actions()}
      </div>{/if}
  </div>
</main>
