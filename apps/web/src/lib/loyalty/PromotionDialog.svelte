<script lang="ts">
  import {
    createLoyaltyPromotion,
    loyaltyKeys,
    toPresentedError,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Dialog,
    Field,
    Input,
    MoneyInput,
    SegmentedControl,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { promotionSummary } from './format';

  /**
   * New promotion (customers-brief §5.4, M+): a multiplier or a flat bonus
   * for orders in a date window (business timezone, both days included),
   * optionally above a minimum order. The summary line restates the draft
   * in words as it is typed. `free_item` stays hidden (D13).
   */
  interface Props {
    open: boolean;
    businessId: string;
    currency: string;
    /** Today in the business timezone (`YYYY-MM-DD`). */
    today: string;
    client: PolicyClient;
  }
  let { open = $bindable(false), businessId, currency, today, client }: Props = $props();

  const queryClient = useQueryClient();

  let name = $state('');
  let type = $state<'multiplier' | 'bonus_points'>('multiplier');
  let multiplier = $state('2');
  let bonus = $state('');
  let minOrder = $state('');
  let from = $state('');
  let to = $state('');
  let touched = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);

  $effect(() => {
    if (open) {
      name = '';
      type = 'multiplier';
      multiplier = '2';
      bonus = '';
      minOrder = '';
      from = today;
      to = today;
      touched = false;
      error = null;
    }
  });

  const DEC2 = /^\d+(\.\d{1,2})?$/;
  const mult = $derived(DEC2.test(multiplier.trim()) ? Number(multiplier.trim()) : null);
  const pts = $derived(/^\d+$/.test(bonus.trim()) ? Number(bonus.trim()) : null);

  const errors = $derived.by(() => {
    if (!touched) return {} as Record<string, string>;
    const e: Record<string, string> = {};
    if (!name.trim()) e.name = m.loyalty_promo_err_name();
    if (type === 'multiplier' && (mult === null || mult < 1.01 || mult > 10))
      e.multiplier = m.loyalty_promo_err_mult();
    if (type === 'bonus_points' && (pts === null || pts < 1 || pts > 100000))
      e.bonus = m.loyalty_promo_err_bonus();
    if (!from) e.from = m.loyalty_promo_err_from();
    if (!to) e.to = m.loyalty_promo_err_to();
    else if (from && to < from) e.to = m.loyalty_promo_err_order();
    return e;
  });

  const summary = $derived(
    promotionSummary(
      {
        type,
        multiplier: mult,
        bonusPoints: pts,
        minOrder: minOrder.trim() || null,
        from,
        to,
      },
      currency,
    ),
  );

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (Object.keys(errors).length || busy) return;
    busy = true;
    error = null;
    try {
      await createLoyaltyPromotion(client, businessId, {
        name: name.trim(),
        type,
        ...(type === 'multiplier' ? { multiplier: mult! } : { bonusPoints: pts! }),
        ...(minOrder.trim() && Number(minOrder) > 0
          ? { conditions: { minOrderAmount: Number(minOrder) } }
          : {}),
        startDate: from,
        endDate: to,
      });
      await queryClient.invalidateQueries({ queryKey: loyaltyKeys.promotions(businessId) });
      open = false;
      toast.success(m.loyalty_name_created({ name: name.trim() }));
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg">
    <form class="flex flex-col gap-5" onsubmit={submit} novalidate>
      <Dialog.Header>
        <Dialog.Title>{m.loyalty_new_promotion()}</Dialog.Title>
        <Dialog.Description>
          {m.loyalty_promo_desc()}
        </Dialog.Description>
      </Dialog.Header>

      <Field.Root invalid={!!errors.name} required>
        <Field.Label>{m.common_name()}</Field.Label>
        <Input bind:value={name} maxlength={80} placeholder={m.loyalty_promo_name_placeholder()} />
        <Field.Error message={errors.name} />
      </Field.Root>

      <Field.Root>
        <Field.Label>{m.loyalty_reward()}</Field.Label>
        <SegmentedControl
          bind:value={
            () => type, (v) => (type = v === 'bonus_points' ? 'bonus_points' : 'multiplier')
          }
          options={[
            { value: 'multiplier', label: m.loyalty_type_multiplier() },
            { value: 'bonus_points', label: m.loyalty_type_bonus() },
          ]}
          block
        />
      </Field.Root>

      <div class="grid gap-5 sm:grid-cols-2">
        {#if type === 'multiplier'}
          <Field.Root invalid={!!errors.multiplier} required>
            <Field.Label>{m.loyalty_multiplier_x()}</Field.Label>
            <Input
              bind:value={multiplier}
              inputmode="decimal"
              placeholder="2"
              class="tabular-nums"
            />
            <Field.Description>{m.loyalty_multiplier_hint()}</Field.Description>
            <Field.Error message={errors.multiplier} />
          </Field.Root>
        {:else}
          <Field.Root invalid={!!errors.bonus} required>
            <Field.Label>{m.loyalty_bonus_per_order()}</Field.Label>
            <Input bind:value={bonus} inputmode="numeric" placeholder="150" class="tabular-nums" />
            <Field.Error message={errors.bonus} />
          </Field.Root>
        {/if}
        <Field.Root>
          <Field.Label>{m.loyalty_min_order_optional()}</Field.Label>
          <MoneyInput bind:value={minOrder} {currency} />
          <Field.Description>{m.loyalty_min_order_hint()}</Field.Description>
        </Field.Root>
      </div>

      <div class="grid grid-cols-2 gap-5">
        <Field.Root invalid={!!errors.from} required>
          <Field.Label>{m.loyalty_first_day()}</Field.Label>
          <Input type="date" bind:value={from} />
          <Field.Error message={errors.from} />
        </Field.Root>
        <Field.Root invalid={!!errors.to} required>
          <Field.Label>{m.loyalty_last_day()}</Field.Label>
          <Input type="date" bind:value={to} min={from || undefined} />
          <Field.Error message={errors.to} />
        </Field.Root>
      </div>

      <p
        class="min-h-6 text-sm leading-6 text-foreground"
        role="status"
        data-testid="promotion-summary"
      >
        {summary ?? ''}
      </p>
      {#if error}<Alert tone="destructive">{error}</Alert>{/if}

      <Dialog.Footer>
        <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
        <Button type="submit" disabled={busy}
          >{busy ? m.loyalty_creating() : m.loyalty_create_promotion()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
