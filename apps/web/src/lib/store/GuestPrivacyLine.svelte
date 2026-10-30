<script lang="ts">
  import type { GuestIntakeSurface } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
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
  const newTab = $derived(external ? ` ${m.store_new_tab()}` : '');
  // The same sentences as `guestNoticeLine` (@ocopus/domain), in the UI language.
  const line = $derived.by(() => {
    const name = restaurantName.trim() || m.store_notice_this_restaurant();
    if (audience === 'staff') {
      return surface === 'waitlist'
        ? m.store_notice_staff_queue({ name })
        : m.store_notice_staff_booking({ name });
    }
    if (surface === 'waitlist') return m.store_notice_guest_queue({ name });
    if (surface === 'reservation') return m.store_notice_guest_booking({ name });
    return m.store_notice_guest_order({ name });
  });
</script>

<p class={cn('text-xs leading-5 text-muted-foreground', className)} data-guest-notice={surface}>
  {line}
  <a
    {href}
    class="font-medium text-foreground underline underline-offset-2 hover:text-primary"
    target={external ? '_blank' : undefined}
    rel={external ? 'noopener' : undefined}
    >{audience === 'staff' ? m.store_notice_guest_notice() : m.store_notice_privacy()}<span
      class="sr-only">{` ${m.store_notice_for({ name: restaurantName })}${newTab}`}</span
    ></a
  >
  ·
  <a
    href={`${href}#contact`}
    class="font-medium text-foreground underline underline-offset-2 hover:text-primary"
    target={external ? '_blank' : undefined}
    rel={external ? 'noopener' : undefined}
    >{m.store_notice_contact()}<span class="sr-only">{` ${restaurantName}${newTab}`}</span></a
  >
</p>
