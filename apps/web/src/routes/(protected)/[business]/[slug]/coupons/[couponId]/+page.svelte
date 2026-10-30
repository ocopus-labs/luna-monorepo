<script lang="ts">
  import {
    ApiError,
    archiveCoupon,
    couponKeys,
    deleteCoupon,
    fetchCoupon,
    formatCount,
    formatDateTime,
    formatMoney,
    shortDay,
    invalidateCoupons,
    toPresentedError,
    toSectionState,
    type CouponRedemptionRow,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    ConfirmDialog,
    DataTable,
    FormSkeleton,
    Icon,
    PageHeader,
    RowActions,
    Section,
    actionsColumn,
    createDataTable,
    moneyColumn,
    moneyText,
    textColumn,
    toast,
    type RowAction,
  } from '@ocopus/ui';
  import { BarChart } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { couponsPage } from '$lib/coupons/access';
  import CouponForm from '$lib/coupons/CouponForm.svelte';
  import CouponsGate from '$lib/coupons/CouponsGate.svelte';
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
   *
   * UI-4e (Detail archetype): `PageHeader` (back, the code, its status, the
   * rule and uses as its line; Archive as the action, Delete in the
   * overflow menu while it has never been used), a `BarChart` of uses per
   * week over 26 weeks (given back stacked in grey; the discount given in
   * the footnote), the builder, and the ledger on the shared `DataTable`
   * (discount in the outlet's currency, a given-back use says so under it).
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

  const neverUsed = $derived(
    !!detail.data &&
      detail.data.coupon.redemptionCount === 0 &&
      detail.data.redemptions.length === 0,
  );
  const usageWeeks = $derived(
    (detail.data?.usage.weeks ?? []).map((w) => ({
      id: w.weekStart,
      label: shortDay(w.weekStart),
      longLabel: m.loyalty_week_of({ day: shortDay(w.weekStart) }),
      values: { uses: w.uses, released: w.released },
      display: {
        uses: m.mkt_u4_coupons_uses_display({
          count: formatCount(w.uses),
          amount: formatMoney(w.discount, detail.data!.usage.currency),
        }),
        released: formatCount(w.released),
      },
    })),
  );
  const usedLately = $derived(usageWeeks.some((w) => w.values.uses > 0 || w.values.released > 0));
  /** Discount given over the 26 weeks: one currency (the business's), summed from the server's weeks. */
  const usageDiscount = $derived(
    (detail.data?.usage.weeks ?? []).reduce((sum, w) => sum + Number(w.discount), 0).toFixed(2),
  );

  const customerLabel = (r: CouponRedemptionRow) =>
    !r.customerId ? m.coupons_guest() : (r.customerName ?? m.coupons_erased_customer());
  function redemptionActions(r: CouponRedemptionRow): RowAction[] {
    const out: RowAction[] = [];
    if (r.orderId && access?.orders)
      out.push({ label: m.mkt_u4_coupons_open_order(), href: `${p!.tenant}/orders/${r.orderId}` });
    const href = customerHref(r);
    if (href) out.push({ label: m.mkt_u4_coupons_open_customer(), href });
    return out;
  }
  const redemptionsModel = createDataTable<CouponRedemptionRow>({
    get data() {
      return detail.data?.redemptions ?? [];
    },
    getRowId: (r) => r.id,
    features: { pagination: { pageSizes: [25] } },
    columns: [
      textColumn<CouponRedemptionRow>({
        id: 'order',
        header: m.coupons_order(),
        value: (r) => r.orderNumber ?? '—',
        sub: (r) => when(r.createdAt),
        primary: true,
        def: { enableSorting: false, size: 240 },
      }),
      textColumn<CouponRedemptionRow>({
        id: 'customer',
        header: m.coupons_col_customer(),
        value: customerLabel,
        def: { enableSorting: false },
      }),
      moneyColumn<CouponRedemptionRow>({
        id: 'discount',
        header: m.coupons_discount(),
        amount: (r) => r.discountAmount,
        currency: () => p!.currency,
        sub: (r) =>
          r.releasedAt
            ? m.mkt_u4_coupons_given_back_on({
                reason: releaseReason(r.releaseReason),
                time: when(r.releasedAt),
              })
            : null,
        def: { enableSorting: false },
      }),
      actionsColumn<CouponRedemptionRow>({
        label: (r) => r.orderNumber ?? m.coupons_order(),
        actions: redemptionActions,
      }),
    ],
  });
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

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else}
  {@const c = detail.data?.coupon ?? null}
  <div class="flex flex-col gap-10 pb-8">
    <PageHeader
      title={c?.code ?? m.coupons_coupon()}
      description={c
        ? `${ruleInWords(c, p.currency)} · ${
            c.totalRedemptionLimit
              ? m.coupons_used_limited({ uses: usesLabel(c) })
              : m.coupons_used_times({ count: c.redemptionCount, uses: usesLabel(c) })
          }`
        : undefined}
      back={{ href: `${p.tenant}/coupons`, label: m.coupons_title() }}
    >
      {#snippet status()}
        {#if c}{@const s = couponStatus(c.status)}<Badge tone={s.tone}>{s.label}</Badge>{/if}
      {/snippet}
      {#snippet actions()}
        {#if c && access.read && access.archive}
          <Button variant="outline" disabled={archiving} onclick={() => setArchived(!c.archivedAt)}
            ><Icon name={c.archivedAt ? 'unarchive' : 'archive'} size={16} />{c.archivedAt
              ? m.coupons_unarchive()
              : m.coupons_archive()}</Button
          >
        {/if}
        {#if c && access.read && access.remove && neverUsed}
          <RowActions
            label={c.code}
            actions={[
              {
                label: m.coupons_delete_code({ code: c.code }),
                icon: 'trash',
                variant: 'destructive',
                onSelect: () => (deleteOpen = true),
              },
            ]}
          />
        {/if}
      {/snippet}
    </PageHeader>

    {#if !access.read}
      <CouponsGate page={p} {access} />
    {:else}
      {#if actionError}
        <Alert tone="destructive" title={m.coupons_action_failed()}>{actionError}</Alert>
      {/if}
      {#if c?.archivedAt}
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
        {#snippet loading()}<FormSkeleton rows={6} toggles />{/snippet}
        {#snippet empty()}{/snippet}
        {#snippet data(d)}
          {@const cp = d.coupon}
          <div class="flex flex-col gap-10">
            {#if usedLately}
              <Section
                title={m.mkt_u4_coupons_by_week()}
                description={m.mkt_u4_coupons_by_week_desc()}
              >
                <BarChart
                  label={m.mkt_u4_coupons_by_week_label({ code: cp.code })}
                  data={usageWeeks}
                  series={[
                    { key: 'uses', label: m.mkt_u4_coupons_uses(), tone: 1 },
                    { key: 'released', label: m.mkt_u4_coupons_given_back(), tone: 'muted' },
                  ]}
                  stacked
                  categories="ordered"
                  scale={{ kind: 'count' }}
                />
                {#snippet footnote()}{m.mkt_u4_coupons_by_week_note({
                    amount: moneyText(usageDiscount, d.usage.currency)?.short ?? '',
                  })}{/snippet}
              </Section>
            {/if}

            <CouponForm page={p} {access} {client} coupon={cp} />

            <Section
              title={m.coupons_redemptions()}
              description={`${m.coupons_redemptions_desc({ code: cp.code })}${
                d.redemptions.length >= 200 ? ` ${m.coupons_redemptions_latest()}` : ''
              }`}
            >
              {#if d.redemptions.length === 0}
                <p class="text-sm text-muted-foreground">{m.coupons_not_used()}</p>
              {:else}
                <DataTable
                  model={redemptionsModel}
                  label={m.coupons_redemptions_caption({ code: cp.code })}
                  folded={!neverUsed && (access.remove || access.archive)
                    ? `${m.coupons_used_cant_delete({ code: cp.code })} ${
                        cp.archivedAt ? m.coupons_is_archived() : m.coupons_archive_hint()
                      }`
                    : null}
                />
              {/if}
            </Section>

            <ConfirmDialog
              bind:open={deleteOpen}
              title={m.coupons_delete_title({ code: cp.code })}
              description={m.coupons_delete_body()}
              confirmLabel={m.coupons_delete_coupon()}
              tone="destructive"
              busy={deleting}
              onConfirm={() => remove(cp.code)}
            />
          </div>
        {/snippet}
      </SectionView>
    {/if}
  </div>
{/if}
