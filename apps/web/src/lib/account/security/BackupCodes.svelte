<script lang="ts">
  import { saveText } from '$lib/files/save';
  import { accountDate } from '$lib/account/time.svelte';
  import { backupCodesFile } from '@ocopus/client-core';
  import { Button, CopyButton, Icon } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Backup codes, shown once (AUTH-FR-17/19): copy all, or download a .txt.
   * Codes are kept only while the dialog is open (PRD 01 §8).
   */
  let { codes, email }: { codes: readonly string[]; email: string } = $props();
  const appName = publicEnv().PUBLIC_APP_NAME;

  function download() {
    const text = backupCodesFile({ appName, email, codes, generatedOn: accountDate(new Date()) });
    void saveText(text, `${appName.toLowerCase().replace(/\s+/g, '-')}-backup-codes.txt`);
  }
</script>

<div class="flex flex-col gap-3">
  <ol
    class="grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl bg-muted px-4 py-4 text-sm font-medium text-foreground tabular-nums sm:gap-x-6 sm:px-5 sm:text-[0.9375rem] sm:tracking-wide"
    aria-label={m.account_backup_codes_label()}
  >
    {#each codes as code (code)}
      <li class="break-all">{code}</li>
    {/each}
  </ol>
  <div class="flex flex-wrap gap-2">
    <CopyButton
      value={codes.join('\n')}
      label={m.account_backup_codes_copy_all()}
      aria-label={m.account_backup_codes_copy_all_aria()}
    />
    <Button variant="outline" size="sm" onclick={download}>
      <Icon name="download" size={16} />
      {m.account_backup_codes_download()}
    </Button>
  </div>
</div>
