<script lang="ts">
  import { accountDate } from '$lib/account/time.svelte';
  import { backupCodesFile } from '@ocopus/client-core';
  import { Button, CopyButton, Icon } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';

  /**
   * Backup codes, shown once (AUTH-FR-17/19): copy all, or download a .txt.
   * Codes are kept only while the dialog is open (PRD 01 §8).
   */
  let { codes, email }: { codes: readonly string[]; email: string } = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;

  function download() {
    const text = backupCodesFile({ appName, email, codes, generatedOn: accountDate(new Date()) });
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${appName.toLowerCase().replace(/\s+/g, '-')}-backup-codes.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }
</script>

<div class="flex flex-col gap-3">
  <ol
    class="grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl bg-muted px-4 py-4 text-sm font-medium text-foreground tabular-nums sm:gap-x-6 sm:px-5 sm:text-[0.9375rem] sm:tracking-wide"
    aria-label="Backup codes"
  >
    {#each codes as code (code)}
      <li class="break-all">{code}</li>
    {/each}
  </ol>
  <div class="flex flex-wrap gap-2">
    <CopyButton value={codes.join('\n')} label="Copy all" aria-label="Copy all backup codes" />
    <Button variant="outline" size="sm" onclick={download}>
      <Icon name="download" size={16} /> Download .txt
    </Button>
  </div>
</div>
