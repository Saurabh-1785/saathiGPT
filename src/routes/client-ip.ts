// Whose address a request counts for (login, /demo and the test-hook limits use req.ip).
// Northflank keeps the X-Forwarded-For entries a visitor sent and adds the connecting address at the
// end. So we count TRUSTED_PROXY_HOPS proxies back from our own socket and never look further left.
// Fastify ignores a plain number for `trustProxy` (every visitor would then share the proxy's
// address), so the count goes in as a function.
import { BlockList, isIPv6 } from 'node:net';
import type { FastifyRequest } from 'fastify';

export const trustHops = (hops: number) => (_address: string, hop: number): boolean => hop < hops;

// Reserved for documentation (RFC 5737), so no real visitor ever has it. scripts/check-client-ip.ts forges it.
export const FORGED_ADDRESS = '192.0.2.1';

const inside = new BlockList();
for (const [net, bits] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16]] as const) inside.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['fc00::', 7], ['fe80::', 10], ['::1', 128]] as const) inside.addSubnet(net, bits, 'ipv6');

function isInside(address: string): boolean {
  const plain = address.replace(/^::ffff:(?=\d+\.)/i, '');
  return inside.check(plain, isIPv6(plain) ? 'ipv6' : 'ipv4');
}

// How the address of this request was chosen, without any address. `forged_used` or `inside_address`
// (an address of the host's own network, which all visitors would share) means the hop count is wrong.
export function forwardedCheck(req: FastifyRequest): { entries: number; forged_used: boolean; inside_address: boolean } {
  const header = String(req.headers['x-forwarded-for'] ?? '');
  return {
    entries: header.split(',').filter((e) => e.trim()).length,
    forged_used: req.ip === FORGED_ADDRESS,
    inside_address: isInside(req.ip),
  };
}
