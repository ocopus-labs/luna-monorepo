<script lang="ts">
  import {
    customerKeys,
    fetchConsentNotice,
    invalidateConsent,
    recordCustomerConsent,
    toPresentedError,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Checkbox,
    Dialog,
    ErrorState,
    Field,
    RadioGroup,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import type { CustomersPage } from './access';

  /**
   * Record or withdraw email marketing consent (customers-brief §5.2, §10;
   * DPDP §6). Recording is an attestation: the notice is shown in full, the
   * manager ticks that the customer agreed (unticked by default) and says how
   * they told you. Withdrawing is one confirm, as easy as giving it.
   */
  interface Props {
    p: CustomersPage;
    client: PolicyClient;
    customerId: string;
    customerName: string;
    /** The customer had unsubscribed: say this is a fresh agreement. */
    regrant?: boolean;
    withdraw?: boolean;
    open: boolean;
  }
  let {
    p,
    client,
    customerId,
    customerName,
    regrant = false,
    withdraw = false,
    open = $bindable(false),
  }: Props = $props();

  const queryClient = useQueryClient();
  const notice = createQuery(() => ({
    queryKey: customerKeys.notice(p.businessId),
    queryFn: () => fetchConsentNotice(client, p.businessId),
    enabled: open && !withdraw,
    staleTime: 5 * 60_000,
  }));

  let agreed = $state(false);
  let source = $state('staff_in_person');
  let busy = $state(false);
  let failure = $state<string | null>(null);

  $effect(() => {
    if (open) {
      agreed = false;
      source = 'staff_in_person';
      failure = null;
    }
  });

  async function save() {
    failure = null;
    busy = true;
    try {
      await recordCustomerConsent(client, p.businessId, customerId, {
        channel: 'email',
        state: withdraw ? 'withdrawn' : 'granted',
        source: source as 'staff_in_person' | 'staff_phone' | 'staff_written',
        ...(withdraw ? {} : { attestation: agreed, noticeVersion: notice.data?.version }),
      });
      await invalidateConsent(queryClient, p.businessId, customerId);
      toast.success(withdraw ? m.cust_consent_toast_withdrawn() : m.cust_consent_toast_recorded());
      open = false;
    } catch (e) {
      failure = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="w-[min(32rem,calc(100%-2rem))]">
    <Dialog.Header>
      <Dialog.Title
        >{withdraw
          ? m.cust_consent_withdraw_title({ name: customerName })
          : m.cust_consent_record_title()}</Dialog.Title
      >
      <Dialog.Description>
        {#if withdraw}
          {m.cust_consent_withdraw_desc()}
        {:else if regrant}
          {m.cust_consent_regrant_desc({ name: customerName })}
        {:else}
          {m.cust_consent_read_desc({ name: customerName })}
        {/if}
      </Dialog.Description>
    </Dialog.Header>

    {#if failure}<Alert tone="destructive">{failure}</Alert>{/if}

    {#if !withdraw}
      <div class="flex flex-col gap-5">
        <blockquote class="border-l-2 border-primary pl-4 text-sm leading-6 text-foreground">
          {#if notice.data}
            {notice.data.text}
          {:else if notice.isError}
            <ErrorState
              title={m.cust_consent_notice_failed()}
              message={notice.error.message}
              onRetry={() => notice.refetch()}
              class="items-start text-left"
            />
          {:else}
            <Skeleton class="h-4 w-full" /><Skeleton class="mt-2 h-4 w-4/5" /><Skeleton
              class="mt-2 h-4 w-2/3"
            />
          {/if}
        </blockquote>
        <Field.Root>
          <Field.Label>{m.cust_consent_how()}</Field.Label>
          <RadioGroup
            bind:value={source}
            options={[
              { value: 'staff_in_person', label: m.cust_consent_how_in_person() },
              { value: 'staff_phone', label: m.cust_consent_how_phone() },
              { value: 'staff_written', label: m.cust_consent_how_written() },
            ]}
          />
        </Field.Root>
        <Field.Root orientation="horizontal" class="items-start gap-3">
          <Checkbox bind:checked={agreed} />
          <Field.Label class="text-sm leading-5 font-normal text-foreground"
            >{m.cust_consent_agreed({ name: customerName, business: p.businessName })}</Field.Label
          >
        </Field.Root>
      </div>
    {/if}

    <Dialog.Footer>
      <Button variant="outline" onclick={() => (open = false)}>{m.common_cancel()}</Button>
      {#if withdraw}
        <Button variant="destructive" loading={busy} onclick={save}
          >{m.cust_consent_withdraw_confirm()}</Button
        >
      {:else}
        <Button loading={busy} disabled={!agreed || !notice.data} onclick={save}
          >{m.cust_record_consent()}</Button
        >
      {/if}
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
