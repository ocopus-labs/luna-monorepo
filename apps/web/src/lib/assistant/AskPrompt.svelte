<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Button, Field, Icon, Input, Popover } from '@ocopus/ui';
  import { assistantPanel } from './panel.svelte';
  import { handoffQuestion } from './handoff';

  /**
   * "Ask about this" (PRD 15 AI-FR-42; analytics ANL-FR-43, ANL-FR-50): a
   * one-line question handed to the assistant panel, which starts a new
   * conversation with it as the first message. The text lives in memory only,
   * never the URL. If consent, the allowance or billing stops it, it waits
   * in the panel's composer.
   *
   * `inline`: the dashboard's always-visible line. `popover`: a header
   * button that opens the line (reports), which also names what is on screen
   * so "this" means something to the assistant.
   */
  interface Props {
    variant?: 'inline' | 'popover';
    placeholder?: string;
    /** What the page is showing, e.g. "Reports, 1 Oct – 7 Oct". */
    about?: string;
    label?: string;
  }

  let {
    variant = 'inline',
    placeholder = 'Ask about your business',
    about,
    label = 'Ask about this',
  }: Props = $props();

  let question = $state('');
  let open = $state(false);
  let trigger = $state<HTMLElement | null>(null);
  let inputRef = $state<HTMLInputElement | null>(null);

  function submit(event: SubmitEvent) {
    event.preventDefault();
    const text = handoffQuestion(question, about);
    if (!text) return;
    question = '';
    open = false;
    // Focus returns here when the panel closes: the popover's trigger, or
    // the inline input itself.
    assistantPanel.handoff(text, variant === 'popover' ? trigger : inputRef);
  }
</script>

{#snippet form(autofocus: boolean)}
  <form class="flex w-full items-end gap-2" onsubmit={submit} data-testid="ask-prompt">
    <Field.Root class="min-w-0 flex-1">
      <Field.Label class="sr-only">{placeholder}</Field.Label>
      <Input
        bind:ref={inputRef}
        bind:value={question}
        {placeholder}
        maxlength={2000}
        autocomplete="off"
        enterkeyhint="send"
        {autofocus}
      />
    </Field.Root>
    <Button type="submit" variant="outline" disabled={!question.trim()}>{m.ai_u4_x_ask()}</Button>
  </form>
{/snippet}

{#if variant === 'inline'}
  <div class="flex w-full max-w-xl items-center gap-3">
    <Icon name="assistant" size={20} class="shrink-0 text-muted-foreground" />
    {@render form(false)}
  </div>
{:else}
  <Popover.Root bind:open>
    <Popover.Trigger>
      {#snippet child({ props })}
        <Button {...props} variant="ghost" bind:ref={trigger}>
          <Icon name="assistant" size={16} />{label}
        </Button>
      {/snippet}
    </Popover.Trigger>
    <Popover.Content align="end" sideOffset={6} class="flex w-[22rem] flex-col gap-3 p-4">
      <div class="flex flex-col gap-0.5">
        <p class="text-sm font-medium text-foreground">{m.ai_u4_x_ask_title()}</p>
        {#if about}<p class="text-sm text-muted-foreground">{m.ai_u4_x_about({ subject: about })}</p>{/if}
      </div>
      {@render form(true)}
    </Popover.Content>
  </Popover.Root>
{/if}
