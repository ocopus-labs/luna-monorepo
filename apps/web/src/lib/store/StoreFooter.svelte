<script lang="ts">
  import { Button } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { customer } from './customer.svelte';

  /** The store footer: account entry, and our name once, small (brief §3.4). */
  interface Props {
    name: string;
    accountHref?: string;
    signedIn?: boolean;
  }

  let { name, accountHref, signedIn = false }: Props = $props();
</script>

<footer
  class="mt-10 flex flex-col items-start gap-3 border-t border-border pt-6 text-sm text-muted-foreground"
>
  {#if accountHref}
    {#if signedIn}
      <Button variant="link" class="h-11 px-0" href={accountHref}>Your account and orders</Button>
    {:else}
      <Button variant="link" class="h-11 px-0" onclick={() => (customer.signInOpen = true)}>
        Sign in to see your orders
      </Button>
    {/if}
  {/if}
  <p>
    {name} · Powered by {publicEnv().PUBLIC_APP_NAME} ·
    <a class="underline-offset-4 hover:underline" href="/credits">Credits</a>
  </p>
</footer>
