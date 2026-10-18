<script lang="ts">
  import type { SocialPlatform } from '@ocopus/domain/browser';
  import { BrandIcon, Button, cn } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { EXTERNAL_REL, SOCIAL_ICON, socialName } from './social';

  /**
   * The business's social links as a row of quiet 44 px marks (plan §7.1):
   * monochrome, named "Instagram, opens in a new tab", focus ring from the
   * derived `ring`. The URLs were canonicalised by the server.
   */
  interface Props {
    links: readonly { platform: SocialPlatform; url: string }[];
    /** The list's name ("Follow The Kitchen"). */
    label: string;
    class?: string;
  }

  let { links, label, class: className }: Props = $props();
</script>

{#if links.length > 0}
  <ul class={cn('-ml-2.5 flex flex-wrap items-center gap-1', className)} aria-label={label}>
    {#each links as s (s.platform)}
      <li>
        <Button
          href={s.url}
          target="_blank"
          rel={EXTERNAL_REL}
          variant="ghost"
          size="icon"
          aria-label={m.store_social_link({ platform: socialName(s.platform) })}
          title={socialName(s.platform)}
          class="rounded-full text-muted-foreground hover:text-foreground"
        >
          <!-- size-5: the button styles shrink an unsized svg to 16 px. -->
          <BrandIcon name={SOCIAL_ICON[s.platform]} class="size-5" />
        </Button>
      </li>
    {/each}
  </ul>
{/if}
