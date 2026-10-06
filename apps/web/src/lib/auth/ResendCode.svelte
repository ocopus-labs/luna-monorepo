<script lang="ts">
  import { Button } from '@ocopus/ui';
  import { RetryCountdown } from '$lib/session/retry-countdown.svelte';

  /**
   * "Send a new code" with a 60 s cooldown (PRD 01 AUTH-FR-05, -11, -12).
   * The countdown is in the button label and announced politely once, when
   * it starts and when it ends, not every second.
   */
  interface Props {
    onResend: () => Promise<boolean>;
    /** Start in cooldown (a code was just sent). */
    startCooling?: boolean;
    cooldownSeconds?: number;
    disabled?: boolean;
  }

  let { onResend, startCooling = true, cooldownSeconds = 60, disabled = false }: Props = $props();
  const countdown = new RetryCountdown();
  let sending = $state(false);
  let announcement = $state('');

  $effect(() => {
    if (startCooling) countdown.start(cooldownSeconds);
    return () => countdown.stop();
  });

  let wasActive = false;
  $effect(() => {
    const active = countdown.active;
    if (wasActive && !active) announcement = 'You can send a new code now.';
    wasActive = active;
  });

  async function resend() {
    sending = true;
    try {
      if (await onResend()) {
        countdown.start(cooldownSeconds);
        announcement = `You can send another code in ${cooldownSeconds} seconds.`;
      }
    } finally {
      sending = false;
    }
  }
</script>

<div class="flex items-center gap-1 text-sm text-muted-foreground">
  <span>Didn't get it?</span>
  <Button
    variant="link"
    size="sm"
    class="px-1 tabular-nums"
    loading={sending}
    disabled={disabled || countdown.active}
    onclick={resend}
  >
    {countdown.active ? `Send a new code in ${countdown.remaining} s` : 'Send a new code'}
  </Button>
  <span class="sr-only" aria-live="polite">{announcement}</span>
</div>
