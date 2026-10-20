<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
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
    /**
     * Sound was turned on on this device before (QA P3-8): while the browser
     * still waits for a first tap, show the plain speaker, not the warning.
     */
    quiet?: boolean;
    class?: string;
  }

  let { state, muted, onEnable, onToggleMute, quiet = false, class: className }: Props = $props();
</script>

{#if state === 'blocked' && quiet}
  <button
    type="button"
    aria-label={m.ui_sound_turn_on()}
    class={cn(
      'inline-flex size-12 cursor-pointer items-center justify-center rounded-xl text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring',
      className,
    )}
    onclick={onEnable}
  >
    <Icon name="sound-on" class="size-6" />
  </button>
{:else if state === 'blocked'}
  <button
    type="button"
    class={cn(
      'inline-flex h-12 cursor-pointer items-center gap-2 rounded-full bg-warning-soft px-4 text-sm font-semibold text-warning-soft-foreground',
      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
      className,
    )}
    onclick={onEnable}
  >
    <!-- The long sentence only where the bar has room (it wrapped to three lines on an 800 px tablet). -->
    <Icon name="sound-off" class="size-5" /><span
      class="whitespace-nowrap xl:hidden"
      aria-hidden="true">{m.ui_sound_turn_on()}</span
    ><span class="whitespace-nowrap max-xl:sr-only">{m.ui_sound_blocked()}</span>
  </button>
{:else if state === 'ready'}
  <div class={cn('inline-flex items-center', className)}>
    <button
      type="button"
      aria-pressed={muted}
      aria-label={m.ui_sound_mute()}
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
            aria-label={m.ui_sound_help()}
            class="inline-flex size-12 cursor-pointer items-center justify-center rounded-xl text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Icon name="info" class="size-5" />
          </button>
        {/snippet}
      </Popover.Trigger>
      <Popover.Content class="flex max-w-72 flex-col gap-2 text-sm">
        <p class="font-semibold text-foreground">{m.ui_sound_none_title()}</p>
        <ul class="list-disc space-y-1 pl-4 text-muted-foreground">
          <li>{m.ui_sound_tip_volume()}</li>
          <li>{m.ui_sound_tip_tab()}</li>
          <li>{m.ui_sound_tip_apps()}</li>
          <li>{m.ui_sound_tip_flash()}</li>
        </ul>
      </Popover.Content>
    </Popover.Root>
  </div>
{/if}
