/**
 * Print one element on its own (a receipt or a kitchen ticket), sized for an
 * 80 mm roll by the print rules in app.css: `printing-receipt` on <html>
 * hides everything but the element marked `data-printing`.
 */
export function printElement(element: HTMLElement | null): void {
  if (!element) return;
  const root = document.documentElement;
  element.setAttribute('data-printing', '');
  root.classList.add('printing-receipt');
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    root.classList.remove('printing-receipt');
    element.removeAttribute('data-printing');
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
  // Browsers that print synchronously have already finished by now.
  setTimeout(done, 1000);
}
