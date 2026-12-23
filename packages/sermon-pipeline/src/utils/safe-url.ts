import { BlockList, isIP } from "node:net";

const PRIVATE_ADDRESSES = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // Carrier-grade NAT, also used by Tailscale.
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // Link-local, including cloud metadata.
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["224.0.0.0", 3], // Multicast, reserved, and broadcast.
] as const) {
  PRIVATE_ADDRESSES.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 96], // Unspecified, loopback, and deprecated IPv4-compatible addresses.
  ["64:ff9b::", 96], // NAT64 can embed a private IPv4 address.
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  PRIVATE_ADDRESSES.addSubnet(network, prefix, "ipv6");
}

function isPublicHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const version = isIP(host);
  if (version) return !PRIVATE_ADDRESSES.check(host, version === 6 ? "ipv6" : "ipv4");
  // Single-label names ("localhost", "metadata") only ever resolve inside a private network.
  return host.includes(".") && !/\.(?:localhost|local|internal|home\.arpa)$/.test(host);
}

/**
 * A plain https URL: no credentials, whitespace, backslashes, or anything else URL parsers disagree on.
 */
const PLAIN_HTTPS_URL =
  /^https:\/\/(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::[0-9]+)?(?:[/?][A-Za-z0-9._~:/?#@!$&'()*+,;=%[\]-]*)?$/;

/** Resolves `value` to its normalized form, or "" (never a safe URL) when it cannot be parsed. */
export function normalizeUrl(value: string, base?: string): string {
  return URL.canParse(value, base) ? new URL(value, base).href : "";
}

/**
 * True for plain https URLs whose host is not a private, loopback, or link-local address. `URL`
 * turns shorthand such as `127.1` or `0x7f000001` into a normal address before it is checked.
 * This checks the name only; it does not resolve DNS.
 */
export function isSafePublicHttpsUrl(value: string): boolean {
  return PLAIN_HTTPS_URL.test(value) && URL.canParse(value) && isPublicHost(new URL(value).hostname);
}
