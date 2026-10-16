/**
 * Mount a chart's drawing after the page has painted (owner dashboard on a
 * budget tablet, 2026-10-16): the evilcharts/LayerChart bar chart costs
 * 2-3 s of main thread there, and inside a navigation that held the whole
 * page back. The figure's text equivalent and keyboard read-out render
 * at once; only the SVG waits for the next frame plus idle time.
 */
export function afterPaint(): { readonly ready: boolean } {
  let ready = $state(false);
  $effect(() => {
    let done = false;
    const show = () => {
      if (!done) ready = true;
    };
    const idle = (
      globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }
    ).requestIdleCallback;
    const frame = requestAnimationFrame(() => {
      if (idle) idle(show, { timeout: 400 });
      else setTimeout(show, 0);
    });
    return () => {
      done = true;
      cancelAnimationFrame(frame);
    };
  });
  return {
    get ready() {
      return ready;
    },
  };
}
