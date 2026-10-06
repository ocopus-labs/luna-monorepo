<script lang="ts">
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import { Button } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';

  // Placeholder in the auth frame. The email-OTP reset flow (send code →
  // enter code → new password) is PRD 01 and needs the OtpInput primitive.
  const { PUBLIC_APP_NAME: appName, PUBLIC_SUPPORT_EMAIL: support } = publicEnv();
</script>

<svelte:head><title>Reset your password · {appName}</title></svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-col gap-2">
    <h1 class="text-2xl font-semibold tracking-tight text-foreground">Reset your password</h1>
    <p class="text-sm text-muted-foreground">
      Resetting by email code is coming soon.
      {#if support}
        Until then, write to <a class="font-medium text-primary underline" href="mailto:{support}"
          >{support}</a
        > and we'll help you back in.
      {/if}
    </p>
  </div>
  <Button href="/login" variant="outline"><ArrowLeft /> Back to sign in</Button>
</div>
