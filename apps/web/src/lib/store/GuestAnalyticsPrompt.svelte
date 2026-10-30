<script lang="ts">
  import { tick } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Button, cn } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { guestNoticeHref } from './guest-notice';
  import { guestAnalytics, type GuestAnalytics } from './guest-analytics.svelte';

  /**
   * The usage statistics question on guest pages (PostHog plan §1.12, PR 5):
   * one calm line in the GuestPrivacyLine style, two equal buttons and a link to
   * what it means. No card, no modal; it sits in the page flow (the footer,
   * the order-placed screen), never over the cart bar.
   *
   * `ask`: shown while this device hasn't answered; after an answer it says
   * so in one line (focus moves there, so a keyboard user isn't dropped).
   * `settings`: on the guest notice's `#analytics` section, the current
   * choice and both buttons, so the guest can change it at any time.
   */
  interface Props {
    slug: string;
    variant?: 'ask' | 'settings';
    class?: string;
    /** Tests. */
    gate?: GuestAnalytics;
  }

  let { slug, variant = 'ask', class: className, gate = guestAnalytics }: Props = $props();

  const app = publicEnv().PUBLIC_APP_NAME;
  const href = $derived(`${guestNoticeHref(slug)}#analytics`);
  const id = $props.id();
  let answered = $state<boolean | null>(null);
  let status = $state<HTMLParagraphElement | null>(null);

  const link = 'font-medium text-foreground underline underline-offset-2 hover:text-primary';

  async function choose(granted: boolean) {
    gate.choose(granted);
    if (variant === 'ask') {
      answered = granted;
      await tick();
      status?.focus();
    }
  }
</script>

{#if variant === 'settings'}
  <div class={cn('flex flex-col gap-3', className)} data-guest-analytics="settings">
    <p class="text-sm leading-6 text-muted-foreground" role="status">
      {m.store_analytics_choice_label()}:
      <span class="font-medium text-foreground"
        >{gate.choice === 'granted'
          ? m.store_analytics_choice_allowed()
          : gate.choice === 'denied'
            ? m.store_analytics_choice_declined()
            : m.store_analytics_choice_none()}</span
      >
    </p>
    <div class="flex flex-wrap gap-2" role="group" aria-label={m.store_analytics_choice_label()}>
      <Button
        size="sm"
        variant="outline"
        aria-pressed={gate.choice === 'granted'}
        onclick={() => choose(true)}>{m.store_analytics_allow()}</Button
      >
      <Button
        size="sm"
        variant="outline"
        aria-pressed={gate.choice === 'denied'}
        onclick={() => choose(false)}>{m.store_analytics_decline()}</Button
      >
    </div>
  </div>
{:else if answered !== null}
  <p
    bind:this={status}
    tabindex="-1"
    role="status"
    class={cn('text-xs leading-5 text-muted-foreground outline-none', className)}
    data-guest-analytics="answered"
  >
    {answered ? m.store_analytics_saved_allowed() : m.store_analytics_saved_declined()}
    <a {href} class={link}>{m.store_analytics_how()}</a>
  </p>
{:else}
  <div class={cn('flex flex-col gap-2.5', className)} data-guest-analytics="ask">
    <p id={`${id}-q`} class="text-xs leading-5 text-muted-foreground">
      {m.store_analytics_ask({ app })}
      <a {href} class={link}>{m.store_analytics_how()}</a>
    </p>
    <div class="flex gap-2" role="group" aria-labelledby={`${id}-q`}>
      <Button size="sm" variant="outline" onclick={() => choose(true)}
        >{m.store_analytics_allow()}</Button
      >
      <Button size="sm" variant="outline" onclick={() => choose(false)}
        >{m.store_analytics_decline()}</Button
      >
    </div>
  </div>
{/if}
