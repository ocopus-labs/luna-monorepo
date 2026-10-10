<script lang="ts">
  import { impersonationModeLabel, minutesLeft, toPresentedError } from '@ocopus/client-core';
  import { useNow, useQueryClient } from '@ocopus/client-core/svelte';
  import { Button, Icon, toast } from '@ocopus/ui';
  import { leaveSupportSession } from '$lib/session/staff';

  /**
   * pa19, the support-session banner (D16): on every protected shell
   * (account, business, POS/KDS, admin) while an admin acts as this user,
   * from the server's session row, never a cookie. Who, as whom, read only
   * or with changes, time left, Stop. Past its time it says so; only Stop
   * still works.
   */
  interface Props {
    session: {
      adminName?: string | null;
      targetName?: string | null;
      targetUserId: string;
      mode: 'read' | 'write';
      expiresAt: string;
      expired: boolean;
    };
  }

  let { session }: Props = $props();
  const queryClient = useQueryClient();
  const now = useNow(15_000);

  const left = $derived(minutesLeft(session.expiresAt, new Date(now.current)));
  const expired = $derived(session.expired || left <= 0);

  let stopping = $state(false);
  async function stop() {
    stopping = true;
    try {
      await leaveSupportSession(queryClient, `/admin/users/${session.targetUserId}`);
    } catch (error) {
      stopping = false;
      toast.error('Couldn’t stop the support session', {
        description: toPresentedError(error).message,
      });
    }
  }
</script>

<div
  role="region"
  aria-label="Support session"
  data-testid="impersonation-banner"
  class="sticky top-0 z-50 flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 text-sm {expired
    ? 'bg-destructive text-destructive-foreground'
    : 'bg-foreground text-background'}"
>
  <Icon name="eye" size={16} class="shrink-0" />
  <p class="min-w-0 flex-1">
    {#if expired}
      <span class="font-semibold">This support session has ended.</span>
      Stop it to go back to the admin console.
    {:else}
      <span class="font-semibold">Support session</span>
      <span class="opacity-80"> · {session.adminName ?? 'An admin'} as </span>
      <span class="font-semibold">{session.targetName ?? 'this user'}</span>
      <span class="opacity-80">
        · {impersonationModeLabel(session.mode)} · {left}
        {left === 1 ? 'minute' : 'minutes'} left</span
      >
    {/if}
  </p>
  <Button
    size="sm"
    variant={expired ? 'secondary' : 'outline'}
    class={expired
      ? ''
      : 'border-background/30 bg-transparent text-background hover:bg-background/10 hover:text-background focus-visible:outline-background'}
    loading={stopping}
    onclick={stop}><Icon name="stop" size={16} /> Stop</Button
  >
</div>
