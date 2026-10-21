/**
 * On pages that show plans: revalidate the build's prices in the browser
 * (brief §4.4). /pricing does it on load; the home page's block when it's
 * scrolled near. Its `mkt:track` events stay on the page (tests listen to
 * them); they are not in the product-event catalog, so nothing sends them.
 */
const root = document.querySelector<HTMLElement>('[data-pricing]');
const track = (name: string, props?: Record<string, string>) =>
  document.dispatchEvent(new CustomEvent('mkt:track', { detail: { name, props } }));

if (root) {
  const go = () => void import('./pricing-live').then((m) => m.revalidate(root, track));
  if (root.dataset.pricing === 'page') go();
  else {
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        go();
      },
      { rootMargin: '400px 0px' },
    );
    io.observe(root);
  }
}

export {};
