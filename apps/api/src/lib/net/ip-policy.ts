import { BlockList, isIP } from 'node:net';

/**
 * Which addresses an outbound fetch may connect to (RX-16 SSRF guard): the
 * public internet only. Private, loopback, link-local, CGNAT, documentation,
 * benchmark, multicast and reserved ranges are refused, in IPv4 and IPv6,
 * and an IPv4-mapped IPv6 address is judged by the IPv4 inside it.
 */

const V4_BLOCKED: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

const V6_BLOCKED: ReadonlyArray<readonly [string, number]> = [
  ['::', 128],
  ['::1', 128],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
];

function blockList(
  subnets: ReadonlyArray<readonly [string, number]>,
  family: 'ipv4' | 'ipv6',
): BlockList {
  const list = new BlockList();
  for (const [net, prefix] of subnets) list.addSubnet(net, prefix, family);
  return list;
}

// Two lists: a BlockList also matches IPv4 against IPv4-mapped IPv6 rules.
const BLOCKED_V4 = blockList(V4_BLOCKED, 'ipv4');
const BLOCKED_V6 = blockList(V6_BLOCKED, 'ipv6');

/** The IPv4 inside a dotted IPv4-mapped IPv6 address (`::ffff:10.0.0.1`). */
const MAPPED_V4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/;

/** True for an address on the public internet. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !BLOCKED_V4.check(ip, 'ipv4');
  if (family !== 6) return false;
  const lower = ip.toLowerCase();
  // The hex form of a mapped address is blocked outright by V6_BLOCKED.
  const mapped = MAPPED_V4.exec(lower);
  if (mapped) return isPublicAddress(mapped[1]);
  return !BLOCKED_V6.check(lower, 'ipv6');
}
