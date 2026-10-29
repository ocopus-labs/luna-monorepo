<script lang="ts">
  import {
    booksKeys,
    booksRangeFromParams,
    createTallyExport,
    downloadTallyExport,
    fetchTallyExports,
    formatDateTime,
    periodLabel,
    tallyExportFileName,
    toPresentedError,
    type TallyExport,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    ErrorState,
    Icon,
    ListSkeleton,
    PageEmpty,
    PageHeader,
    PeriodStepper,
    Section,
    toast,
    type BadgeTone,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { saveFile } from '$lib/files/save';
  import BooksBody from '$lib/finance/books/BooksBody.svelte';
  import BooksGate from '$lib/finance/books/BooksGate.svelte';
  import BooksTabs from '$lib/finance/books/BooksTabs.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import { booksPeriod } from '$lib/finance/books/period';
  import type { PageProps } from './$types';

  /**
   * RX-32 Export to Tally: a TallyPrime import file of the books for a
   * period (business calendar), built on the server from the journal:
   * ledgers (parties with their name, GSTIN and state only) and one voucher
   * per entry. Re-importing a period updates the vouchers Tally already has.
   * Rupees only. Every file and download is audited on the API; the list is
   * the history of files made, newest first.
   */
  let { data }: PageProps = $props();
  const books = useBooks(() => data);
  const p = $derived(books.p);
  const access = $derived(books.access);
  const queryClient = useQueryClient();
  const range = $derived(
    books.today ? booksRangeFromParams(page.url.searchParams, books.today) : null,
  );
  const currency = $derived(books.currency ?? 'INR');
  const inr = $derived(currency === 'INR');

  const history = createQuery(() => ({
    queryKey: booksKeys.tallyExports(p?.businessId ?? ''),
    queryFn: () => fetchTallyExports(books.client, p!.businessId, 0, 10),
    enabled: !!p && !!access?.tallyHistory,
  }));

  let creating = $state(false);
  let downloading = $state<string | null>(null);

  async function save(e: TallyExport) {
    if (!p) return;
    downloading = e.id;
    try {
      const blob = await downloadTallyExport(books.client, p.businessId, e.id);
      await saveFile(blob, tallyExportFileName(e));
      await queryClient.invalidateQueries({ queryKey: booksKeys.tallyExports(p.businessId) });
    } catch (err) {
      toast.error(m.finance_books_tally_download_failed(), {
        description: toPresentedError(err).message,
      });
    } finally {
      downloading = null;
    }
  }

  async function create() {
    if (!p || !range || creating) return;
    creating = true;
    try {
      const made = await createTallyExport(books.client, p.businessId, range);
      toast.success(m.finance_books_tally_ready(), {
        description: m.finance_books_tally_vouchers({ count: made.recordCount ?? 0 }),
      });
      await save(made);
    } catch (err) {
      toast.error(m.finance_books_tally_failed(), {
        description: toPresentedError(err).message,
      });
    } finally {
      creating = false;
      await queryClient.invalidateQueries({ queryKey: booksKeys.tallyExports(p.businessId) });
    }
  }

  // Message functions, called at render time so the words follow the language.
  const STATUS: Record<string, { label: () => string; tone: BadgeTone }> = {
    generating: { label: m.finance_export_status_generating, tone: 'info' },
    ready: { label: m.finance_export_status_ready, tone: 'success' },
    downloaded: { label: m.finance_export_status_downloaded, tone: 'neutral' },
    failed: { label: m.finance_export_status_failed, tone: 'destructive' },
  };
  const downloadable = (e: TallyExport) => e.status === 'ready' || e.status === 'downloaded';
  const created = (iso: string) => (p ? formatDateTime(iso, { timeZone: p.timezone }) : '');
  const label = (e: { from: string; to: string }) =>
    books.today ? periodLabel(e, books.today) : `${e.from} – ${e.to}`;
  const downloads = (n: number) =>
    n === 0
      ? m.finance_export_not_downloaded()
      : n === 1
        ? m.finance_export_downloaded_once()
        : m.finance_export_downloaded_times({ count: n });
  const period = $derived(
    range && p ? booksPeriod(() => page.url, range, books.today, p.fyStartMonth) : null,
  );
</script>

<svelte:head
  ><title
    >{m.finance_books_tab_tally()} · {m.finance_books_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if p && access}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.finance_books_tab_tally()} description={m.finance_books_tally_lead()}>
      {#snippet tabs()}
        {#if access?.read}<BooksTabs page={p} {access} current="tally" />{/if}
      {/snippet}
    </PageHeader>

    {#if !access.read}
      <BooksGate page={p} {access} />
    {:else}
      <BooksBody overview={books.overview} current="tally">
        {#if !access?.tallyHistory}
          <!-- the tab is hidden without access; a typed URL lands here -->
          <PageEmpty
            kind="restricted"
            level={2}
            title={m.finance_books_forbidden()}
            description={m.finance_ask_owner_access()}
          />
        {:else}
          {#if period}<div><PeriodStepper {...period} /></div>{/if}
          {#if !inr}
            <p class="text-sm text-warning-ink">
              <span class="font-medium">{m.finance_books_tally_inr_title()}</span>
              {m.finance_books_tally_inr_body({ currency })}
            </p>
          {/if}

          <section class="flex flex-col gap-4 border-b pb-6" aria-labelledby="tally-file">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <div class="flex min-w-0 flex-col gap-0.5">
                <h2 id="tally-file" class="text-[0.9375rem] font-semibold text-foreground">
                  {m.finance_books_tally_file_title()}
                </h2>
                {#if range}
                  <p class="text-sm text-muted-foreground" data-tally-period>
                    {m.finance_books_tally_period({ period: label(range) })}
                  </p>
                {/if}
              </div>
              {#if access.tallyExport}
                <Button onclick={create} disabled={creating || !inr || !range} data-tally-create>
                  <Icon name="download" size={16} />{creating
                    ? m.finance_books_tally_creating()
                    : m.finance_books_tally_create()}
                </Button>
              {/if}
            </div>
            <ul
              class="flex max-w-2xl list-disc flex-col gap-1.5 pl-5 text-sm leading-6 text-muted-foreground"
            >
              <li>{m.finance_books_tally_how_import()}</li>
              <li>{m.finance_books_tally_how_reimport()}</li>
              <li>{m.finance_books_tally_how_parties()}</li>
            </ul>
          </section>

          <Section title={m.finance_books_tally_history()}>
            {#if history.isError && !history.data}
              <ErrorState
                level={3}
                title={m.finance_books_tally_history_failed()}
                message={toPresentedError(history.error).message}
                onRetry={() => history.refetch()}
                class="items-start text-left"
              />
            {:else if history.isPending}
              <ListSkeleton rows={3} />
            {:else if (history.data?.exports.length ?? 0) === 0}
              <PageEmpty
                kind="first-run"
                level={3}
                title={m.finance_books_tally_none_title()}
                description={m.finance_books_tally_none_body()}
              />
            {:else if history.data}
              <ul class="divide-y border-y text-[0.875rem]" data-tally-history>
                {#each history.data.exports as e (e.id)}
                  {@const st = STATUS[e.status] ?? STATUS.failed!}
                  <li class="flex items-center justify-between gap-4 py-3">
                    <div class="flex min-w-0 flex-col gap-0.5">
                      <span class="flex flex-wrap items-center gap-x-2 gap-y-1 text-foreground">
                        {label(e)}
                        <Badge tone={st.tone}>{st.label()}</Badge>
                      </span>
                      <span class="text-xs text-muted-foreground tabular-nums">
                        {e.createdByName
                          ? m.finance_export_created_by({
                              when: created(e.createdAt),
                              name: e.createdByName,
                            })
                          : created(e.createdAt)}
                        {#if e.recordCount !== null}· {m.finance_books_tally_vouchers({
                            count: e.recordCount,
                          })}{/if}
                        {#if downloadable(e)}· {downloads(e.downloadCount)}{/if}
                      </span>
                      {#if e.status === 'failed' && e.error}
                        <span class="text-xs text-destructive"
                          >{m.finance_export_failed_reason({ error: e.error })}</span
                        >
                      {/if}
                    </div>
                    {#if downloadable(e)}
                      <Button
                        variant="outline"
                        size="sm"
                        class="min-h-11 shrink-0"
                        disabled={downloading === e.id}
                        aria-label={m.finance_books_tally_download_aria({ period: label(e) })}
                        onclick={() => save(e)}
                        ><Icon name="download" size={16} /><span class="max-sm:sr-only"
                          >{m.finance_export_download()}</span
                        ></Button
                      >
                    {/if}
                  </li>
                {/each}
              </ul>
            {/if}
          </Section>
        {/if}
      </BooksBody>
    {/if}
  </div>
{/if}
