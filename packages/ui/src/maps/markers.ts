/**
 * Our map pin (the primary teardrop the Leaflet pickers drew, in tokens):
 * `MapPin.svelte` in markup (over a static preview), `pinElement()` as a DOM
 * element for `new mapboxgl.Marker({ element, anchor: 'bottom' })`.
 * Decorative (`aria-hidden`): the map's text equivalent says where it is.
 */
export const PIN_CLASSES = {
  root: 'relative block h-10 w-9',
  head: 'absolute inset-x-0 top-0 block size-9 rotate-45 rounded-full rounded-br-none border-[3px] border-background bg-primary shadow-md',
  dot: 'absolute top-[11px] left-[11px] block size-[14px] rounded-full bg-background',
} as const;

export function pinElement(): HTMLElement {
  // Mapbox positions the element it is given (`.mapboxgl-marker`, absolute
  // with a transform): the pin goes inside it, never on it.
  const marker = document.createElement('span');
  marker.setAttribute('aria-hidden', 'true');
  marker.className = 'cursor-grab active:cursor-grabbing';
  const pin = document.createElement('span');
  pin.className = PIN_CLASSES.root;
  for (const part of [PIN_CLASSES.head, PIN_CLASSES.dot]) {
    const span = document.createElement('span');
    span.className = part;
    pin.append(span);
  }
  marker.append(pin);
  return marker;
}
