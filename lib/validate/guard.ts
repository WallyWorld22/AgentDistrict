import { BlockList, isIP } from "node:net";

/**
 * The SSRF guard for `/validate`.
 *
 * `/validate` fetches a URL a stranger typed, from the District's own servers.
 * Left open, that is a way to make the District call its own loopback, the
 * cloud metadata service at 169.254.169.254, or anything on a private network
 * it can reach, and read the answer back. Three layers stop it:
 *
 * 1. **The URL** (`checkTargetUrl`): https only, the default port only, a
 *    domain name (never an IP literal, in any of the spellings the URL parser
 *    folds into one), no credentials, no single-label or local-only names, and
 *    a path that is the well-known card path or ends in `.json`.
 * 2. **Every address the name resolves to** (`isForbiddenAddress`): loopback,
 *    private, shared (CGNAT), link-local (which holds the metadata service),
 *    multicast, documentation, benchmarking, reserved and every IPv6 range that
 *    can carry an IPv4 address inside it. One forbidden address refuses the
 *    whole name, because the connection could land on any of them.
 * 3. **At connect time** (`guardedLookup`): the check runs inside the socket's
 *    own DNS lookup, so the address that was checked is the address that is
 *    dialled. See `lib/validate/fetch-card.ts`.
 *
 * Every redirect hop goes through all three again.
 */

/** The only path fetched when the visitor gives a bare domain. */
export const WELL_KNOWN_CARD_PATH = "/.well-known/agent-card.json";

/** Longest input accepted, before any parsing. */
export const MAX_TARGET_LENGTH = 2048;

/** A refusal the visitor reads. It names what was wrong, never what was fetched. */
export class TargetRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TargetRefused";
  }
}

/* -------------------------------------------------------------------------- */
/* Addresses                                                                   */
/* -------------------------------------------------------------------------- */

const BLOCKED_V4: Array<[string, number]> = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // shared address space (CGNAT)
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, including the 169.254.169.254 metadata service
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, and 255.255.255.255 broadcast
];

const BLOCKED_V6: Array<[string, number]> = [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["::ffff:0:0", 96], // IPv4-mapped: would reach any IPv4 address, private ones included
  ["64:ff9b::", 96], // NAT64: the same
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64], // discard
  ["2001::", 23], // IETF protocol assignments, Teredo among them
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4: embeds an IPv4 address
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated)
  ["ff00::", 8], // multicast
];

// Two lists, not one: Node's `BlockList` checks an IPv4 address in its
// IPv4-mapped IPv6 form too, so the `::ffff:0:0/96` rule in a shared list would
// match every IPv4 address there is.
const blockedV4 = new BlockList();
for (const [network, prefix] of BLOCKED_V4) blockedV4.addSubnet(network, prefix, "ipv4");
const blockedV6 = new BlockList();
for (const [network, prefix] of BLOCKED_V6) blockedV6.addSubnet(network, prefix, "ipv6");

/** Only global unicast IPv6 (2000::/3) is ever dialled; everything outside it is refused. */
const globalUnicastV6 = new BlockList();
globalUnicastV6.addSubnet("2000::", 3, "ipv6");

/**
 * True when the District must never connect to `address`.
 *
 * Anything that is not a well-formed IPv4 or IPv6 address is forbidden too: an
 * address the guard cannot classify is not an address it can vouch for.
 */
export function isForbiddenAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  const family = isIP(bare);
  if (family === 4) return blockedV4.check(bare, "ipv4");
  if (family === 6) {
    if (!globalUnicastV6.check(bare, "ipv6")) return true;
    return blockedV6.check(bare, "ipv6");
  }
  return true;
}

/* -------------------------------------------------------------------------- */
/* URLs                                                                        */
/* -------------------------------------------------------------------------- */

/** Names that only ever mean "this machine" or "this network". */
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".arpa"];

function isLocalName(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.$/, "");
  if (name === "localhost" || !name.includes(".")) return true;
  return LOCAL_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/**
 * Throw `TargetRefused` unless `url` names a public host over https, on the
 * default port, with no credentials. The rule for every URL somebody else
 * chose: the validator's target (`checkTargetUrl`) and an agent's live-run
 * webhook (`lib/runtime/webhook.ts`).
 */
export function checkPublicUrl(url: URL): void {
  if (url.protocol !== "https:") {
    throw new TargetRefused("Only https:// addresses are allowed.");
  }
  if (url.username || url.password) {
    throw new TargetRefused("Addresses with a username or password in them are not fetched.");
  }
  if (url.port !== "") {
    throw new TargetRefused("Only the default HTTPS port (443) is fetched.");
  }
  // The WHATWG parser has already folded 2130706433, 0x7f.1 and 127.1 into
  // 127.0.0.1, and bracketed IPv6 keeps its brackets in `hostname`.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) !== 0) {
    throw new TargetRefused("Enter a domain name, not an IP address.");
  }
  if (isLocalName(host)) {
    throw new TargetRefused("That name only works inside a private network, so it is not fetched.");
  }
}

/**
 * Throw `TargetRefused` unless `url` is a URL the validator may fetch.
 *
 * Used on the visitor's URL and again on every redirect `Location`.
 */
export function checkTargetUrl(url: URL): void {
  if (url.protocol !== "https:") {
    throw new TargetRefused("Only https:// addresses can be validated.");
  }
  checkPublicUrl(url);
  if (url.pathname !== WELL_KNOWN_CARD_PATH && !url.pathname.toLowerCase().endsWith(".json")) {
    throw new TargetRefused(
      `Only ${WELL_KNOWN_CARD_PATH} or an address ending in .json is fetched.`,
    );
  }
}

/**
 * The visitor's input as the URL to fetch.
 *
 * A bare domain (`example.com`, `example.com/`) means its well-known card; a
 * full `https://` URL is taken as is when it names the well-known path or a
 * `.json` file, and as its domain's well-known card when it names the root.
 */
export function parseTarget(raw: string): URL {
  const input = raw.trim();
  if (!input) throw new TargetRefused("Enter a domain or an agent card URL.");
  if (input.length > MAX_TARGET_LENGTH) throw new TargetRefused("That address is too long.");
  if (/[\s\u0000-\u001f\u007f]/.test(input)) {
    throw new TargetRefused("That address has spaces or control characters in it.");
  }

  // `example.com:443` is a host and a port, not a scheme called "example.com".
  const hasScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(input);
  if (hasScheme && !/^https:\/\//i.test(input)) {
    throw new TargetRefused("Only https:// addresses can be validated.");
  }

  let url: URL;
  try {
    url = new URL(hasScheme ? input : `https://${input}`);
  } catch {
    throw new TargetRefused("That is not a valid domain or URL.");
  }
  url.hash = "";
  if (url.pathname === "/" && !url.search) url.pathname = WELL_KNOWN_CARD_PATH;

  checkTargetUrl(url);
  return url;
}
