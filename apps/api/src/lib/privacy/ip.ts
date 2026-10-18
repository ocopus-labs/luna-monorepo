/**
 * Network-only renderings of a client address, for anything that keeps or
 * exports one (API key last-used, compliance PR-4 data exports): the host
 * part is dropped so the value no longer points at one device.
 */

/**
 * The network, not the host (BE-KEY-12, compliance PR-4).
 * IPv4 → /24 (`203.0.113.0/24`), IPv6 → /48. Anything unparseable → null.
 */
export function truncateIp(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const v4 = ip.replace(/^::ffff:/i, '');
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v4);
  if (m) {
    const parts = m.slice(1, 4).map(Number);
    if (parts.some((n) => n > 255)) return null;
    return `${parts.join('.')}.0/24`;
  }
  if (ip.includes(':')) {
    const [head] = ip.split('%');
    const groups = expandIpv6(head ?? '');
    if (!groups) return null;
    return `${groups.slice(0, 3).join(':')}::/48`;
  }
  return null;
}

function expandIpv6(ip: string): string[] | null {
  if (!/^[0-9a-fA-F:]+$/.test(ip)) return null;
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (missing < 0) return null;
  const all = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (all.some((g) => g.length === 0 || g.length > 4)) return null;
  return all.map((g) => g.toLowerCase().replace(/^0+(?=.)/, ''));
}
