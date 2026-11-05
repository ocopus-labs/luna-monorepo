/**
 * "Directions" for a guest (MAP-3): open the phone's own maps app.
 *
 * - iPhone, iPad and Mac: Apple Maps (`maps.apple.com` opens the app);
 * - Android: a `geo:` link, which offers the person's installed maps apps;
 * - anything else, and the server render: Google Maps on the web.
 *
 * Only the place goes into the link (the pin, or the address when there is
 * no pin) and the business's public name as the label; nothing about the
 * guest. These links go to the person's own maps app, not to Mapbox.
 */
export type MapsApp = 'google' | 'apple' | 'geo';

export interface Destination {
  point: { lat: number; lng: number } | null;
  /** The business's public name, shown as the place's label. */
  name: string;
  address: string | null;
}

/**
 * The maps app for this device, from its user agent. iPadOS asks for the
 * desktop site ("Macintosh"), so a Mac and an iPad both get Apple Maps.
 */
export function mapsAppFor(userAgent: string): MapsApp {
  if (/android/i.test(userAgent)) return 'geo';
  if (/iphone|ipad|ipod|macintosh|mac os x/i.test(userAgent)) return 'apple';
  return 'google';
}

const coords = (p: { lat: number; lng: number }) => `${p.lat},${p.lng}`;

/** The link for one app, or null with neither a pin nor an address. */
export function directionsHref(app: MapsApp, d: Destination): string | null {
  const query = [d.name, d.address].filter(Boolean).join(', ');
  if (!d.point && !d.address) return null;
  if (app === 'apple') {
    const params = new URLSearchParams(
      d.point ? { daddr: coords(d.point), q: d.name } : { daddr: query },
    );
    return `https://maps.apple.com/?${params}`;
  }
  if (app === 'geo') {
    return d.point
      ? `geo:${coords(d.point)}?q=${coords(d.point)}(${encodeURIComponent(d.name)})`
      : `geo:0,0?q=${encodeURIComponent(query)}`;
  }
  return d.point
    ? `https://www.google.com/maps/dir/?api=1&destination=${coords(d.point)}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

/** Web links open in a new tab; `geo:` hands off to the app in place. */
export const opensInNewTab = (href: string): boolean => href.startsWith('https:');
