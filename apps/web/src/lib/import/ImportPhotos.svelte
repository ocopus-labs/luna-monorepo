<script lang="ts">
  import {
    failedImagesCsv,
    fetchImportImages,
    importKeys,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon, Progress, Section, countText } from '@ocopus/ui';
  import { saveText } from '$lib/files/save';
  import { imageErrorText } from './labels';

  /**
   * RX-16: the photos of an item import, fetched in the background after the
   * rows went in. Polled while any is pending; the ones that couldn't be
   * fetched download as a file (row, product, URLs, why). A photo never
   * holds a row back.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    runId: string;
    fileName: string;
  }

  let { client, businessId, runId, fileName }: Props = $props();

  const status = createQuery(() => ({
    queryKey: importKeys.images(businessId, runId),
    queryFn: () => fetchImportImages(client, businessId, runId),
    refetchInterval: (q: { state: { data?: { pending: number } } }) =>
      (q.state.data?.pending ?? 1) > 0 ? 3_000 : false,
  }));
  const s = $derived(status.data);
  const total = $derived(s ? s.pending + s.done + s.failed : 0);

  function download() {
    if (!s) return;
    const csv = failedImagesCsv(s.failedRows, imageErrorText, {
      row: m.import_col_row(),
      product: m.import_col_what(),
      urls: m.import_images_csv_urls(),
      problem: m.import_errors_csv_problem(),
    });
    void saveText(csv, `${fileName.replace(/\.[^.]+$/, '')}-photos-to-fix.csv`, 'text/csv;charset=utf-8');
  }
</script>

{#if s && total > 0}
  <Section title={m.import_images_title()} count={total}>
    <div class="flex max-w-2xl flex-col gap-3" aria-live="polite">
      {#if s.pending > 0}
        <Progress
          value={s.done + s.failed}
          max={total}
          label={m.import_images_title()}
          valueText={m.import_images_pending({ pending: countText(s.pending), total: countText(total) })}
          hatched
        />
        <p class="text-sm text-muted-foreground tabular-nums">
          {m.import_images_pending({ pending: countText(s.pending), total: countText(total) })}
        </p>
      {/if}
      {#if s.done > 0}
        <p class="text-sm text-foreground tabular-nums">
          {m.import_images_done({ done: countText(s.done) })}
        </p>
      {/if}
      {#if s.failed > 0}
        <div class="flex flex-wrap items-center gap-3">
          <p class="text-sm text-warning-ink tabular-nums">
            {m.import_images_failed({ count: countText(s.failed) })}
          </p>
          <Button variant="outline" size="sm" onclick={download}>
            <Icon name="download" size={16} />{m.import_images_download()}
          </Button>
        </div>
      {/if}
    </div>
  </Section>
{/if}
