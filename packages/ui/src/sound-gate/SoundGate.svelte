<script lang="ts">
  import Icon from '../icons/Icon.svelte';
  import { Popover } from '../popover';
  import { cn } from '../utils';

  /**
   * The sound control for alert screens (ORD-FR-58). Browsers block audio
   * until a tap, so until then it reads "Sound is blocked — tap to enable"
   * on a warning pill; once on, a speaker toggles mute (a device preference).
   * The popover lists why a device may still be silent (Lightspeed's
   * checklist, research §7.6).
   */
  interface Props {
    state: 'unsupported' | 'blocked' | 'ready';
    muted: boolean;
    onEnable: () => void;
    onToggleMute: () => void;
    class?: string;
  }

  let { state, muted, onEnable, onToggleMute, class: className }: Props = $props();
</script>

{#if state === 'blocked'}
  <button
    type="button"
    class={cn(
      'inline-flex h-12 cursor-pointer items-center gap-2 rounded-full bg-warning-soft px-4 text-sm font-semibold text-warning-soft-foreground',
      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
      className,
    )}
    onclick={onEnable}
  >
    <Icon name="sound-off" class="size-5" /><span class="sm:hidden">Turn on sound</span><span
      class="max-sm:hidden">Sound is blocked — tap to enable</span
    >
  </button>
{:else if state === 'ready'}
  <div class={cn('inline-flex items-center', className)}>
    <button
      type="button"
      aria-pressed={muted}
      aria-label="Mute alerts"
      class="inline-flex size-12 cursor-pointer items-center justify-center rounded-xl text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
      onclick={onToggleMute}
    >
      <Icon
        name={muted ? 'sound-off' : 'sound-on'}
        class={cn('size-6', muted && 'text-muted-foreground')}
      />
    </button>
    <Popover.Root>
      <Popover.Trigger>
        {#snippet child({ props })}
          <button
            {...props}
            type="button"
            aria-label="Sound help"
            class="inline-flex size-12 cursor-pointer items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Icon name="info" class="size-5" />
          </button>
        {/snippet}
      </Popover.Trigger>
      <Popover.Content class="flex max-w-72 flex-col gap-2 text-sm">
        <p class="font-semibold text-foreground">No sound?</p>
        <ul class="list-disc space-y-1 pl-4 text-muted-foreground">
          <li>Turn the device volume up.</li>
          <li>Check this browser tab isn't muted.</li>
          <li>Close other apps playing audio.</li>
          <li>Sounds always come with a flash on screen.</li>
        </ul>
      </Popover.Content>
    </Popover.Root>
  </div>
{/if}
