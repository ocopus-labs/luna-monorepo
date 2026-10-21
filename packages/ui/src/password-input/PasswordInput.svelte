<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Input, { type InputProps } from '../input/Input.svelte';
  import IconButton from '../icon-button/IconButton.svelte';
  import { cn } from '../utils';

  type Props = Omit<InputProps, 'type'> & {
    showLabel?: string;
    hideLabel?: string;
  };

  let {
    value = $bindable(),
    ref = $bindable(null),
    showLabel,
    hideLabel,
    class: className,
    autocomplete = 'current-password',
    ...rest
  }: Props = $props();

  let revealed = $state(false);
</script>

<!-- data-private: never in a session recording (PostHog plan §1.10). -->
<div class="relative" data-private>
  <Input
    bind:value
    bind:ref
    type={revealed ? 'text' : 'password'}
    {autocomplete}
    autocapitalize="off"
    spellcheck={false}
    class={cn('pr-12', className as string)}
    {...rest}
  />
  <IconButton
    label={revealed ? (hideLabel ?? m.ui_password_hide()) : (showLabel ?? m.ui_password_show())}
    icon={revealed ? 'eye-off' : 'eye'}
    aria-pressed={revealed}
    class="absolute top-0 right-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
    disabled={rest.disabled}
    onclick={() => (revealed = !revealed)}
  />
</div>
