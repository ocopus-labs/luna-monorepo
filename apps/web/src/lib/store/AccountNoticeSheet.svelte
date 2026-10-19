<script lang="ts">
  import { toPresentedError } from '@ocopus/client-core';
  import { MINIMUM_ACCOUNT_AGE } from '@ocopus/domain/browser';
  import { Alert, Button, Checkbox, Field, Sheet } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { acceptNotice, customer, refuseUnderAge } from './customer.svelte';

  /**
   * The storefront account notice (compliance PR-5): before a signed-in
   * account is used for checkout or loyalty, the holder reads our notice and
   * confirms they are 18 or older (DPDP s.9). Under 18, the account is
   * refused and erased; ordering as a guest stays open where the restaurant
   * allows it. Dismissible except when `required` (the checkout gate).
   */
  interface Props {
    required?: boolean;
  }
  let { required = false }: Props = $props();

  const product = publicEnv().PUBLIC_APP_NAME;
  let adult = $state(false);
  let busy = $state<'accept' | 'refuse' | null>(null);
  let error = $state<string | null>(null);
  let refused = $state(false);
  let refusedMessage = $state('');
  let confirmRefuse = $state(false);

  async function accept() {
    busy = 'accept';
    error = null;
    try {
      await acceptNotice();
    } catch (err) {
      error = toPresentedError(err).message;
    } finally {
      busy = null;
    }
  }

  async function underAge() {
    busy = 'refuse';
    error = null;
    try {
      refusedMessage = await refuseUnderAge();
      refused = true;
    } catch (err) {
      error = toPresentedError(err).message;
    } finally {
      busy = null;
    }
  }

  const link = 'font-medium text-foreground underline underline-offset-2 hover:text-primary';
</script>

<Sheet.Root
  bind:open={customer.noticeOpen}
  onOpenChange={(next) => {
    if (!next && required && customer.noticeRequired) customer.noticeOpen = true;
  }}
>
  <Sheet.Content
    side="bottom"
    showClose={!required}
    class="rounded-t-[1.75rem] px-5 pt-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] md:inset-x-auto md:left-1/2 md:w-[min(30rem,calc(100%-3rem))] md:-translate-x-1/2"
  >
    <Sheet.Header class="items-start text-left">
      <Sheet.Title class="text-xl font-semibold">{m.store_account_notice_title()}</Sheet.Title>
      <Sheet.Description class="text-sm leading-6 text-muted-foreground">
        <RichText text={m.store_account_notice_body({ product, link: slot('link') })}>
          {#snippet part()}<a class={link} href="/privacy" target="_blank" rel="noopener"
              >{m.store_account_notice_link()}<span class="sr-only"> {m.store_new_tab()}</span></a
            >{/snippet}
        </RichText>
      </Sheet.Description>
    </Sheet.Header>

    {#if refused}
      <Alert tone="info" class="mt-4">
        {refusedMessage || m.store_account_refused({ age: MINIMUM_ACCOUNT_AGE })}
      </Alert>
      <Button
        size="touch"
        variant="outline"
        class="mt-4 w-full"
        onclick={() => {
          customer.noticeOpen = false;
          refused = false;
        }}>{m.common_close()}</Button
      >
    {:else}
      {#if error}<Alert tone="destructive" class="mt-4">{error}</Alert>{/if}
      <Field.Root orientation="horizontal" class="mt-5" required>
        <Checkbox bind:checked={adult} name="adult" />
        <Field.Label class="font-normal">{m.store_account_adult({ age: MINIMUM_ACCOUNT_AGE })}</Field.Label
        >
      </Field.Root>
      <Button
        size="touch"
        class="mt-5 h-14 w-full rounded-full text-base font-semibold"
        disabled={!adult || busy !== null}
        loading={busy === 'accept'}
        onclick={accept}
      >
        {m.store_continue()}
      </Button>
      {#if confirmRefuse}
        <div class="mt-4 flex flex-col gap-3 border-t border-border pt-4">
          <p class="text-sm leading-6 text-muted-foreground">
            {m.store_account_under_age_warning({ age: MINIMUM_ACCOUNT_AGE })}
          </p>
          <div class="flex gap-2">
            <Button
              variant="outline"
              class="flex-1"
              disabled={busy !== null}
              onclick={() => (confirmRefuse = false)}>{m.common_back()}</Button
            >
            <Button
              variant="destructive"
              class="flex-1"
              disabled={busy !== null}
              loading={busy === 'refuse'}
              onclick={underAge}>{m.store_account_delete_mine()}</Button
            >
          </div>
        </div>
      {:else}
        <Button
          variant="ghost"
          size="touch"
          class="mt-2 w-full"
          disabled={busy !== null}
          onclick={() => (confirmRefuse = true)}
        >
          {m.store_account_under_age({ age: MINIMUM_ACCOUNT_AGE })}
        </Button>
      {/if}
    {/if}
  </Sheet.Content>
</Sheet.Root>
