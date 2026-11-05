import { describe, expect, it } from 'vitest';
import { directionsHref, mapsAppFor, opensInNewTab } from './directions';

const pin = { lat: 18.55912, lng: 73.78644 };
const d = { point: pin, name: 'Café Sai & Co', address: 'Baner Rd, Pune 411045' };

describe('directions (MAP-3)', () => {
  it('picks the device’s maps app', () => {
    expect(mapsAppFor('Mozilla/5.0 (Linux; Android 11; TB-X306X)')).toBe('geo');
    expect(mapsAppFor('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('apple');
    expect(mapsAppFor('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('apple');
    expect(mapsAppFor('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('google');
    expect(mapsAppFor('')).toBe('google');
  });

  it('links to the pin', () => {
    expect(directionsHref('google', d)).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=18.55912,73.78644',
    );
    expect(directionsHref('apple', d)).toBe(
      'https://maps.apple.com/?daddr=18.55912%2C73.78644&q=Caf%C3%A9+Sai+%26+Co',
    );
    expect(directionsHref('geo', d)).toBe(
      'geo:18.55912,73.78644?q=18.55912,73.78644(Caf%C3%A9%20Sai%20%26%20Co)',
    );
  });

  it('falls back to the address without a pin, and to nothing without either', () => {
    const noPin = { ...d, point: null };
    expect(directionsHref('google', noPin)).toBe(
      'https://www.google.com/maps/search/?api=1&query=Caf%C3%A9%20Sai%20%26%20Co%2C%20Baner%20Rd%2C%20Pune%20411045',
    );
    expect(directionsHref('geo', noPin)).toMatch(/^geo:0,0\?q=Caf/);
    expect(directionsHref('apple', noPin)).toMatch(/^https:\/\/maps\.apple\.com\/\?daddr=Caf/);
    expect(directionsHref('google', { ...noPin, address: null })).toBeNull();
  });

  it('opens web links in a new tab, hands geo: to the app', () => {
    expect(opensInNewTab('https://maps.apple.com/?daddr=1,2')).toBe(true);
    expect(opensInNewTab('geo:1,2')).toBe(false);
  });
});
