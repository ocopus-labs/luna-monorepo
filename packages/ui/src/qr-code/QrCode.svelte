<script lang="ts">
  import { encode } from 'uqr';
  import { cn } from '../utils';

  /**
   * A QR code drawn locally as one SVG path (PRD 01 AUTH-FR-17: an
   * `otpauth://` key never leaves the browser to be rendered). Always dark
   * modules on a light quiet zone (`scan-ink` on `scan-paper`) in both themes,
   * because scanners read inverted codes poorly. `label` is the accessible
   * name (empty: decorative, hidden from assistive tech); give the same data as text nearby for people who can't scan.
   */
  interface Props {
    value: string;
    label: string;
    /** Rendered size in px (the SVG scales; this sets width and height). */
    size?: number;
    class?: string;
  }

  let { value, label, size = 176, class: className }: Props = $props();

  const QUIET = 2;
  const qr = $derived(encode(value, { ecc: 'M', border: 0 }));
  const span = $derived(qr.size + QUIET * 2);
  const path = $derived.by(() => {
    let d = '';
    qr.data.forEach((row, y) => {
      row.forEach((on, x) => {
        if (on) d += `M${x + QUIET} ${y + QUIET}h1v1h-1z`;
      });
    });
    return d;
  });
</script>

<!-- An empty label makes it decorative (e.g. a thumbnail inside a named button). -->
<svg
  role={label ? 'img' : undefined}
  aria-label={label || undefined}
  aria-hidden={label ? undefined : 'true'}
  viewBox="0 0 {span} {span}"
  width={size}
  height={size}
  shape-rendering="crispEdges"
  class={cn('shrink-0 rounded-lg bg-scan-paper text-scan-ink', className)}
>
  <path d={path} fill="currentColor" />
</svg>
