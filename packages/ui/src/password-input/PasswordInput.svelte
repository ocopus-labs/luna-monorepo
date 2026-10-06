<script lang="ts">
  import Eye from '@lucide/svelte/icons/eye';
  import EyeOff from '@lucide/svelte/icons/eye-off';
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
    showLabel = 'Show password',
    hideLabel = 'Hide password',
    class: className,
    autocomplete = 'current-password',
    ...rest
  }: Props = $props();

  let revealed = $state(false);
</script>

<div class="relative">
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
    label={revealed ? hideLabel : showLabel}
    icon={revealed ? EyeOff : Eye}
    aria-pressed={revealed}
    class="absolute top-0 right-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
    disabled={rest.disabled}
    onclick={() => (revealed = !revealed)}
  />
</div>
