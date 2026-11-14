<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { setOwnPin, type PolicyClient } from '@ocopus/client-core';
  import { isWeakPin, PIN_LENGTH, PIN_PATTERN } from '@ocopus/domain/browser';
  import { Alert, Button, Dialog, Field, Input, toast } from '@ocopus/ui';
  import { errorCode, teamErrorMessage } from './errors';

  /**
   * Set or change your own approval PIN (TEAM-FR-52/-53, BE-TEAM-28):
   * entered twice, masked, 4–6 digits, weak PINs refused; changing needs the
   * current one. Used on your team sheet and (CQ-11) right from the launch
   * checklist. The PIN is never stored, logged or prefilled.
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    businessId: string;
    /** A PIN is set already: ask for the current one. */
    changing: boolean;
    onSaved: () => void | Promise<void>;
  }

  let { open = $bindable(), client, businessId, changing, onSaved }: Props = $props();

  let current = $state('');
  let pin = $state('');
  let again = $state('');
  let busy = $state(false);
  let errors = $state<{ current?: string; pin?: string; again?: string; form?: string }>({});

  $effect(() => {
    if (open) {
      current = '';
      pin = '';
      again = '';
      errors = {};
    }
  });

  const digits = (v: string) => v.replace(/\D/g, '').slice(0, PIN_LENGTH.max);

  function validate(): boolean {
    const e: typeof errors = {};
    if (changing && !/^\d{4,8}$/.test(current)) e.current = m.team_pin_err_current();
    if (!PIN_PATTERN.test(pin))
      e.pin = m.team_pin_err_length({ min: PIN_LENGTH.min, max: PIN_LENGTH.max });
    else if (isWeakPin(pin)) e.pin = m.team_err_pin_weak();
    else if (again !== pin) e.again = m.team_pin_err_match();
    errors = e;
    return Object.keys(e).length === 0;
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (busy || !validate()) return;
    busy = true;
    try {
      await setOwnPin(client, businessId, pin, changing ? current : undefined);
      open = false;
      toast.success(changing ? m.team_pin_changed() : m.team_pin_set_toast(), {
        description: m.team_pin_toast_desc(),
      });
      await onSaved();
    } catch (failure) {
      const code = errorCode(failure);
      const text = teamErrorMessage(failure);
      if (code === 'MANAGER_PIN_INVALID') errors = { current: text };
      else if (code === 'MANAGER_PIN_WEAK') errors = { pin: text };
      else errors = { form: text };
    } finally {
      pin = '';
      again = '';
      current = '';
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="w-[min(26rem,calc(100%-2rem))]" data-private>
    <form class="flex flex-col gap-5" onsubmit={save} novalidate autocomplete="off">
      <Dialog.Header>
        <Dialog.Title>{changing ? m.team_pin_change_title() : m.team_pin_set_title()}</Dialog.Title>
        <Dialog.Description
          >{m.team_pin_dialog_desc({
            min: PIN_LENGTH.min,
            max: PIN_LENGTH.max,
          })}</Dialog.Description
        >
      </Dialog.Header>
      {#if changing}
        <Field.Root invalid={!!errors.current}>
          <Field.Label>{m.team_pin_current()}</Field.Label>
          <Input
            type="password"
            inputmode="numeric"
            autocomplete="current-password"
            maxlength={8}
            value={current}
            oninput={(e) => (current = e.currentTarget.value.replace(/\D/g, '').slice(0, 8))}
          />
          {#if errors.current}<Field.Error>{errors.current}</Field.Error>{/if}
        </Field.Root>
      {/if}
      <Field.Root invalid={!!errors.pin}>
        <Field.Label>{m.team_pin_new()}</Field.Label>
        <Input
          type="password"
          inputmode="numeric"
          autocomplete="new-password"
          maxlength={PIN_LENGTH.max}
          value={pin}
          oninput={(e) => (pin = digits(e.currentTarget.value))}
        />
        {#if errors.pin}<Field.Error>{errors.pin}</Field.Error>{:else}<Field.Description
            >{m.team_pin_hint()}</Field.Description
          >{/if}
      </Field.Root>
      <Field.Root invalid={!!errors.again}>
        <Field.Label>{m.team_pin_again()}</Field.Label>
        <Input
          type="password"
          inputmode="numeric"
          autocomplete="new-password"
          maxlength={PIN_LENGTH.max}
          value={again}
          oninput={(e) => (again = digits(e.currentTarget.value))}
        />
        {#if errors.again}<Field.Error>{errors.again}</Field.Error>{/if}
      </Field.Root>
      {#if errors.form}<Alert tone="destructive">{errors.form}</Alert>{/if}
      <Dialog.Footer class="flex-row gap-2 sm:justify-end">
        <Button type="button" variant="outline" class="max-sm:flex-1" onclick={() => (open = false)}
          >{m.common_cancel()}</Button
        >
        <Button type="submit" class="max-sm:flex-1" loading={busy}
          >{changing ? m.team_pin_change() : m.team_pin_set()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
