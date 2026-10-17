<script lang="ts">
  import { guestNoticeLine, type GuestIntakeSurface } from '@ocopus/domain/browser';
  import { cn } from '@ocopus/ui';
  import { guestNoticeHref } from './guest-notice';

  /**
   * The one-line guest notice under a contact field (compliance PR-5): who
   * uses the details and for what, with links to the notice Luna hosts for
   * the restaurant and to its privacy contact. Calm on purpose: no badge, no
   * box. `audience="staff"` words it for a host taking a guest's details.
   */
  interface Props {
    restaurantName: string;
    slug: string;
    surface: GuestIntakeSurface;
    audience?: 'guest' | 'staff';
    class?: string;
  }

  let { restaurantName, slug, surface, audience = 'guest', class: className }: Props = $props();
  const href = $derived(guestNoticeHref(slug));
  const external = $derived(audience === 'staff');
</script>

<p class={cn('text-xs leading-5 text-muted-foreground', className)} data-guest-notice={surface}>
  {guestNoticeLine(restaurantName, surface, audience)}
  <a
    {href}
    class="font-medium text-foreground underline underline-offset-2 hover:text-primary"
    target={external ? '_blank' : undefined}
    rel={external ? 'noopener' : undefined}
    >{audience === 'staff' ? 'Guest notice' : 'Privacy'}<span class="sr-only"
      >{` for ${restaurantName}`}{external ? ' (opens in a new tab)' : ''}</span
    ></a
  >
  ·
  <a
    href={`${href}#contact`}
    class="font-medium text-foreground underline underline-offset-2 hover:text-primary"
    target={external ? '_blank' : undefined}
    rel={external ? 'noopener' : undefined}
    >Contact<span class="sr-only"
      >{` ${restaurantName}`}{external ? ' (opens in a new tab)' : ''}</span
    ></a
  >
</p>
