<script lang="ts">
  import {
    ApiError,
    archiveCoupon,
    couponKeys,
    deleteCoupon,
    fetchCoupon,
    formatDateTime,
    formatMoney,
    invalidateCoupons,
    toPresentedError,
    toSectionState,
    type CouponRedemptionRow,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Alert, Badge, Button, ConfirmDialog, Icon, Skeleton, toast } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { couponsPage } from '$lib/coupons/access';
  import CouponForm from '$lib/coupons/CouponForm.svelte';
  import CouponsNotice from '$lib/coupons/CouponsNotice.svelte';
  import { couponStatus, releaseReason, ruleInWords, usesLabel } from '$lib/coupons/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * One coupon (customers-brief §5.5, §9): the builder prefilled (edits apply
   * to new uses only), Archive / Unarchive, Delete while it has never been
   * used, and the redemptions ledger. A released use stays on the ledger with
   * the reason it was given back.
   */
  let { data }: PageProps = $props();
  const p = $derived(couponsPage(data));
  const access = $derived(data.coupons);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const id = $derived(page.params.couponId ?? '');

  const detail = createQuery(() => ({
    queryKey: couponKeys.detail(p?.businessId ?? '', id),
    queryFn: () => fetchCoupon(client, p!.businessId, id),
    enabled: !!p && !!access?.read && !!id,
  }));
  const section = $derived(toSectionState(detail, { isEmpty: () => false }));
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );

  let archiving = $state(false);
  let deleteOpen = $state(false);
  let deleting = $state(false);
  let actionError = $state<string | null>(null);

  async function setArchived(archived: boolean) {
    if (!p || archiving) return;
    archiving = true;
    actionError = null;
    try {
      const c = await archiveCoupon(client, p.businessId, id, archived);
      await invalidateCoupons(queryClient, p.businessId);
      toast.success(
        archived
          ? m.coupons_archived_toast({ code: c.code })
          : m.coupons_back_toast({ code: c.code }),
      );
    } catch (e) {
      actionError = toPresentedError(e).message;
    } finally {
      archiving = false;
    }
  }

  async function remove(code: string) {
    if (!p || deleting) return;
    deleting = true;
    actionError = null;
    try {
      await deleteCoupon(client, p.businessId, id);
      deleteOpen = false;
      queryClient.removeQueries({ queryKey: couponKeys.detail(p.businessId, id) });
      await invalidateCoupons(queryClient, p.businessId);
      toast.success(m.coupons_deleted_toast({ code }));
      await goto(`${p.tenant}/coupons`, { replaceState: true });
    } catch (e) {
      deleteOpen = false;
      actionError =
        e instanceof ApiError && e.code === 'COUPON_IN_USE'
          ? m.coupons_in_use({ code })
          : toPresentedError(e).message;
      if (e instanceof ApiError && e.code === 'COUPON_IN_USE') {
        await invalidateCoupons(queryClient, p.businessId);
      }
    } finally {
      deleting = false;
    }
  }

  const customerHref = (r: CouponRedemptionRow) =>
    access?.customers && r.customerId && r.customerName
      ? `${p!.tenant}/customers?customer=${r.customerId}`
      : null;
  const when = (iso: string) => formatDateTime(iso, { timeZone: p!.timezone });
</script>

<svelte:head
  ><title
    >{p
      ? m.coupons_head_sub_business({
          page: detail.data?.coupon.code ?? m.coupons_coupon(),
          business: p.businessName,
        })
      : m.coupons_head_sub({ page: detail.data?.coupon.code ?? m.coupons_coupon() })}</title
  ></svelte:head
>

{#snippet customer(r: CouponRedemptionRow)}
  {@const href = customerHref(r)}
  {#if !r.customerId}
    <span class="text-muted-foreground">{m.coupons_guest()}</span>
  {:else if !r.customerName}
    <span class="text-muted-foreground">{m.coupons_erased_customer()}</span>
  {:else if href}
    <Button variant="link" {href} class="h-auto min-h-11 px-0 font-normal">{r.customerName}</Button>
  {:else}
    {r.customerName}
  {/if}
{/snippet}

{#snippet order(r: CouponRedemptionRow)}
  {#if r.orderId && access?.orders}
    <Button
      variant="link"
      href={`${p!.tenant}/orders/${r.orderId}`}
      class="h-auto min-h-11 px-0 font-normal tabular-nums"
      >{r.orderNumber ?? m.coupons_order()}</Button
    >
  {:else if r.orderNumber}
    <span class="tabular-nums">{r.orderNumber}</span>
  {:else}
    <span class="text-muted-foreground">—</span>
  {/if}
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <header class="flex flex-col gap-3">
      <Button
        variant="ghost"
        size="sm"
        href={`${p.tenant}/coupons`}
        class="-ml-3 self-start text-muted-foreground"
        ><Icon name="arrow-left" size={16} />{m.coupons_title()}</Button
      >
      {#if detail.data}
        {@const c = detail.data.coupon}
        {@const s = couponStatus(c.status)}
        <div class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
          <div class="flex min-w-0 flex-col gap-1">
            <div class="flex flex-wrap items-center gap-3">
              <h1
                class="font-mono text-[1.75rem] leading-9 font-semibold tracking-[-0.01em] break-all text-foreground"
              >
                {c.code}
              </h1>
              <Badge tone={s.tone}>{s.label}</Badge>
            </div>
            <p class="text-[0.875rem] leading-6 text-muted-foreground tabular-nums">
              {ruleInWords(c, p.currency)} · {c.totalRedemptionLimit
                ? m.coupons_used_limited({ uses: usesLabel(c) })
                : m.coupons_used_times({ count: c.redemptionCount, uses: usesLabel(c) })}
            </p>
          </div>
          {#if access.archive}
            <Button
              variant="outline"
              disabled={archiving}
              onclick={() => setArchived(!c.archivedAt)}
              ><Icon name={c.archivedAt ? 'unarchive' : 'archive'} size={16} />{c.archivedAt
                ? m.coupons_unarchive()
                : m.coupons_archive()}</Button
            >
          {/if}
        </div>
      {:else}
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {#if detail.isPending && access.read}<span class="sr-only">{m.coupons_coupon()}</span
            ><Skeleton class="h-9 w-48" />{:else}{m.coupons_coupon()}{/if}
        </h1>
      {/if}
    </header>

    {#if !access.read}
      <CouponsNotice page={p} {access} />
    {:else}
      {#if actionError}
        <Alert tone="destructive" title={m.coupons_action_failed()}>{actionError}</Alert>
      {/if}
      {#if detail.data?.coupon.archivedAt}
        <Alert tone="info" role="none" title={m.coupons_status_archived()}>
          {m.coupons_archived_body()}
        </Alert>
      {/if}
      <SectionView
        state={section}
        noun={m.coupons_noun_coupon()}
        featureLabel={m.coupons_title()}
        {featureHref}
        onRetry={() => detail.refetch()}
        retrying={detail.isFetching}
      >
        {#snippet loading()}
          <div class="grid items-start gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
            <div class="flex flex-col gap-8">
              {#each [0, 1, 2] as i (i)}
                <div class="flex flex-col gap-3 border-b pb-8">
                  <Skeleton class="h-5 w-28" /><Skeleton class="h-11 w-full" /><Skeleton
                    class="h-4 w-2/3"
                  />
                </div>
              {/each}
            </div>
            <div class="flex flex-col gap-3 rounded-xl border p-5">
              <Skeleton class="h-4 w-20" /><Skeleton class="h-6 w-32" />
              {#each [0, 1, 2, 3] as i (i)}<Skeleton class="h-4 w-full" />{/each}
            </div>
          </div>
        {/snippet}
        {#snippet empty()}{/snippet}
        {#snippet data(d)}
          {@const c = d.coupon}
          <div class="flex flex-col gap-10">
            <CouponForm page={p} {access} {client} coupon={c} />

            <section aria-labelledby="cp-redemptions" class="flex flex-col gap-4 border-t pt-8">
              <div class="flex flex-col gap-1">
                <h2 id="cp-redemptions" class="text-base font-semibold text-foreground">
                  {m.coupons_redemptions()}
                </h2>
                <p class="text-sm leading-6 text-muted-foreground">
                  {m.coupons_redemptions_desc({ code: c.code })}{d.redemptions.length >= 200
                    ? ` ${m.coupons_redemptions_latest()}`
                    : ''}
                </p>
              </div>
              {#if d.redemptions.length === 0}
                <p class="border-y py-8 text-sm text-muted-foreground">{m.coupons_not_used()}</p>
              {:else}
                <div class="overflow-x-auto max-md:hidden">
                  <table class="w-full border-collapse text-[0.875rem]">
                    <caption class="sr-only"
                      >{m.coupons_redemptions_caption({ code: c.code })}</caption
                    >
                    <thead>
                      <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                        <th scope="col" class="py-2 pr-3 font-medium">{m.coupons_col_time()}</th>
                        <th scope="col" class="py-2 pr-3 font-medium">{m.coupons_order()}</th>
                        <th scope="col" class="py-2 pr-3 font-medium">{m.coupons_col_customer()}</th
                        >
                        <th scope="col" class="py-2 pr-3 text-right font-medium"
                          >{m.coupons_discount()}</th
                        >
                        <th scope="col" class="py-2 pl-6 font-medium">{m.coupons_col_released()}</th
                        >
                      </tr>
                    </thead>
                    <tbody class="divide-y">
                      {#each d.redemptions as r (r.id)}
                        <tr>
                          <td
                            class="py-1.5 pr-3 whitespace-nowrap text-muted-foreground tabular-nums"
                            >{when(r.createdAt)}</td
                          >
                          <td class="py-1.5 pr-3">{@render order(r)}</td>
                          <td class="py-1.5 pr-3 text-foreground">{@render customer(r)}</td>
                          <td
                            class="py-1.5 pr-3 text-right whitespace-nowrap tabular-nums {r.releasedAt
                              ? 'text-muted-foreground line-through'
                              : 'text-foreground'}">{formatMoney(r.discountAmount, p.currency)}</td
                          >
                          <td class="py-1.5 pl-6 text-muted-foreground tabular-nums">
                            {#if r.releasedAt}
                              {releaseReason(r.releaseReason)} · {when(r.releasedAt)}
                            {:else}
                              <span class="sr-only">{m.coupons_not_released()}</span><span
                                aria-hidden="true">—</span
                              >
                            {/if}
                          </td>
                        </tr>
                      {/each}
                    </tbody>
                  </table>
                </div>
                <ul
                  class="divide-y border-y md:hidden"
                  aria-label={m.coupons_redemptions_of({ code: c.code })}
                >
                  {#each d.redemptions as r (r.id)}
                    <li class="flex items-start justify-between gap-3 py-2.5">
                      <div class="flex min-w-0 flex-col">
                        <span class="flex flex-wrap items-center gap-x-2 text-[0.9375rem]"
                          >{@render order(r)}<span class="text-muted-foreground">·</span
                          >{@render customer(r)}</span
                        >
                        <span class="text-xs text-muted-foreground tabular-nums"
                          >{when(r.createdAt)}{#if r.releasedAt}
                            · {releaseReason(r.releaseReason)}, {when(r.releasedAt)}{/if}</span
                        >
                      </div>
                      <span
                        class="shrink-0 pt-3 text-sm tabular-nums {r.releasedAt
                          ? 'text-muted-foreground line-through'
                          : 'text-foreground'}">{formatMoney(r.discountAmount, p.currency)}</span
                      >
                    </li>
                  {/each}
                </ul>
              {/if}
            </section>

            {#if access.remove || access.archive}
              <section aria-labelledby="cp-delete" class="flex flex-col gap-3 border-t pt-8">
                <h2 id="cp-delete" class="text-base font-semibold text-foreground">
                  {m.coupons_delete_coupon()}
                </h2>
                {#if c.redemptionCount === 0 && d.redemptions.length === 0}
                  <p class="max-w-prose text-sm leading-6 text-muted-foreground">
                    {m.coupons_never_used()}
                  </p>
                  {#if access.remove}
                    <Button
                      variant="destructive-ghost"
                      class="self-start"
                      onclick={() => (deleteOpen = true)}
                      ><Icon name="trash" size={16} />{m.coupons_delete_code({
                        code: c.code,
                      })}</Button
                    >
                  {/if}
                {:else}
                  <p class="max-w-prose text-sm leading-6 text-muted-foreground">
                    {m.coupons_used_cant_delete({ code: c.code })}
                    {c.archivedAt ? m.coupons_is_archived() : m.coupons_archive_hint()}
                  </p>
                  {#if access.archive && !c.archivedAt}
                    <Button
                      variant="outline"
                      class="self-start"
                      disabled={archiving}
                      onclick={() => setArchived(true)}
                      ><Icon name="archive" size={16} />{m.coupons_archive_code({
                        code: c.code,
                      })}</Button
                    >
                  {/if}
                {/if}
              </section>
            {/if}

            <ConfirmDialog
              bind:open={deleteOpen}
              title={m.coupons_delete_title({ code: c.code })}
              description={m.coupons_delete_body()}
              confirmLabel={m.coupons_delete_coupon()}
              tone="destructive"
              busy={deleting}
              onConfirm={() => remove(c.code)}
            />
          </div>
        {/snippet}
      </SectionView>
    {/if}
  </div>
{/if}
