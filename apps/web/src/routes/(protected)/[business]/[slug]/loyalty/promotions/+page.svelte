<script lang="ts">
  import {
    dateKey,
    fetchLoyaltyPromotions,
    formatMoney,
    formatPoints,
    loyaltyKeys,
    toPresentedError,
    toSectionState,
    updateLoyaltyPromotion,
    type LoyaltyPromotion,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    PageTabs,
    TableSkeleton,
    actionsColumn,
    countColumn,
    createDataTable,
    textColumn,
    toast,
  } from '@ocopus/ui';
  import { loyaltyBlock, loyaltyPage, loyaltyTabs } from '$lib/loyalty/access';
  import {
    multiplierLabel,
    promotionStatus,
    promotionTypeLabel,
    promotionWindow,
  } from '$lib/loyalty/format';
  import LoyaltyGate from '$lib/loyalty/LoyaltyGate.svelte';
  import PromotionDialog from '$lib/loyalty/PromotionDialog.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Loyalty promotions (customers-brief §5.4, cu12): every promotion, newest
   * first, with its window in the business timezone, the server's status
   * (Scheduled / Active / Ended / Inactive) and the bonus points it has
   * given so far. Managers create them and switch them off and on.
   *
   * UI-4e (List archetype): called "Bonus points" in the tabs, so it isn't
   * confused with Settings › Promotions (till offers). `PageHeader` with the
   * area's tabs and one New action (not repeated by the first run), the
   * shared `DataTable` with Turn off / on in the row menu, `LoyaltyGate`.
   */
  let { data }: PageProps = $props();
  const p = $derived(loyaltyPage(data));
  const access = $derived(data.loyalty);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const promotions = createQuery(() => ({
    queryKey: loyaltyKeys.promotions(p?.businessId ?? ''),
    queryFn: () => fetchLoyaltyPromotions(client, p!.businessId),
    enabled: !!p && !!access?.promotions,
  }));
  const section = $derived(
    toSectionState(promotions, { isEmpty: (d: LoyaltyPromotion[]) => d.length === 0 }),
  );

  let creating = $state(false);
  let toggling = $state<string | null>(null);

  async function toggle(promo: LoyaltyPromotion) {
    if (toggling) return;
    toggling = promo.id;
    try {
      const saved = await updateLoyaltyPromotion(client, p!.businessId, promo.id, {
        active: !promo.active,
      });
      queryClient.setQueryData<LoyaltyPromotion[]>(loyaltyKeys.promotions(p!.businessId), (list) =>
        list?.map((x) => (x.id === saved.id ? saved : x)),
      );
      toast.success(
        saved.active
          ? m.loyalty_promo_on({ name: saved.name })
          : m.loyalty_promo_off({ name: saved.name }),
      );
    } catch (e) {
      toast.error(toPresentedError(e).message);
    } finally {
      toggling = null;
    }
  }

  const reward = (x: LoyaltyPromotion) =>
    x.type === 'multiplier'
      ? multiplierLabel(x.multiplier)
      : x.bonusPoints
        ? formatPoints(x.bonusPoints, { signed: true })
        : '—';
  const condition = (x: LoyaltyPromotion) =>
    x.minOrderAmount
      ? m.loyalty_orders_over({ amount: formatMoney(x.minOrderAmount, p!.currency) })
      : m.loyalty_every_order();
  const canToggle = (x: LoyaltyPromotion) => !!access?.managePromotions && x.status !== 'ended';
  const block = $derived(access ? loyaltyBlock(access, 'promotions') : null);
  const tabsList = $derived(p && access ? loyaltyTabs(p, access, 'promotions') : []);
  const none = $derived(section.status === 'empty');

  const model = createDataTable<LoyaltyPromotion>({
    get data() {
      return promotions.data ?? [];
    },
    getRowId: (x) => x.id,
    columns: [
      textColumn<LoyaltyPromotion>({
        id: 'name',
        header: m.common_name(),
        value: (x) => x.name,
        sub: (x) => `${promotionTypeLabel(x.type)} ${reward(x)} · ${condition(x)}`,
        tag: (x) => (x.status === 'active' ? null : promotionStatus(x.status).label),
        primary: true,
        def: { enableSorting: false, size: 320 },
      }),
      textColumn<LoyaltyPromotion>({
        id: 'window',
        header: m.loyalty_col_window(),
        value: (x) => promotionWindow(x, p!.timezone, today),
        def: { enableSorting: false, meta: { hideOnMobile: true } },
      }),
      countColumn<LoyaltyPromotion>({
        id: 'awarded',
        header: m.loyalty_col_awarded(),
        count: (x) => x.pointsAwarded,
        def: { enableSorting: false },
      }),
      actionsColumn<LoyaltyPromotion>({
        label: (x) => x.name,
        actions: (x) =>
          canToggle(x)
            ? [
                {
                  label: x.active ? m.loyalty_turn_off() : m.loyalty_turn_on(),
                  icon: x.active ? 'stop' : 'start',
                  onSelect: () => void toggle(x),
                },
              ]
            : [],
      }),
    ],
  });
</script>

<svelte:head
  ><title
    >{p
      ? m.loyalty_head_sub_business({
          page: m.loyalty_tab_promotions(),
          business: p.businessName,
        })
      : m.loyalty_head_sub({ page: m.loyalty_tab_promotions() })}</title
  ></svelte:head
>

{#snippet header(description: string)}
  <PageHeader title={m.loyalty_title()} {description}>
    {#snippet actions()}
      {#if access?.settings && !block}
        <Button variant="outline" href={`${p!.tenant}/settings/loyalty`}
          ><Icon name="settings" size={16} />{m.loyalty_programme_rules()}</Button
        >
      {/if}
      {#if access?.managePromotions && !block && !none}
        <Button onclick={() => (creating = true)}
          ><Icon name="plus" size={16} />{m.loyalty_new_promotion()}</Button
        >
      {/if}
    {/snippet}
    {#snippet tabs()}
      {#if tabsList.length}<PageTabs label={m.loyalty_title()} tabs={tabsList} />{/if}
    {/snippet}
  </PageHeader>
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if block}
  <div class="flex flex-col gap-8">
    {@render header(m.loyalty_promo_lead_short())}
    <LoyaltyGate page={p} {access} {block} section="promotions" />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    {@render header(m.loyalty_promo_lead())}

    <SectionView
      state={section}
      noun={m.loyalty_noun_promotions()}
      featureLabel={m.loyalty_title()}
      onRetry={() => promotions.refetch()}
      retrying={promotions.isFetching}
    >
      {#snippet loading()}
        <TableSkeleton
          label={m.loyalty_promotions_label()}
          headers={[m.common_name(), m.loyalty_col_window(), m.loyalty_col_awarded()]}
          rows={3}
          subLine
        />
      {/snippet}
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          level={2}
          icon="loyalty"
          title={m.loyalty_promo_empty_title()}
          description={m.loyalty_promo_empty_body()}
          action={access.managePromotions
            ? { label: m.loyalty_new_promotion(), onclick: () => (creating = true), icon: 'plus' }
            : null}
        />
      {/snippet}
      {#snippet data()}
        <DataTable {model} label={m.loyalty_promo_caption()} />
      {/snippet}
    </SectionView>
  </div>

  {#if access.managePromotions}
    <PromotionDialog
      bind:open={creating}
      businessId={p.businessId}
      currency={p.currency}
      {today}
      {client}
    />
  {/if}
{/if}
