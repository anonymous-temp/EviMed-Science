/**
 * A host name or address that stays inside the deployment's own network (the one rule of what a private address is, for every module
 * that decides whether plaintext may reach a host). Its own module because the check is generic and a module outside the GEO set may
 * not import one from a GEO module (`geoFirewall.test.mjs`): the social channel, the probe gateway and the AI-react chat client read the
 * same rule, and a test holds it equal to the probe gateway's `isPrivateHost` over the ranges.
 */

/**
 * Whether plaintext to this host stays inside the deployment's own network: loopback, RFC 1918, CGNAT, link-local, an IPv6 loopback,
 * unique-local or link-local address, `.local`/`.internal`/`.localhost`, or a bare name. The same rule as the probe gateway's
 * `isPrivateHost` (`geoProbeGateway.mjs`), restated here because a module outside the GEO set may not import one; a test holds the two
 * equal over the ranges, so the social channel and the probe host cannot disagree about what a private address is.
 * @param {string} hostname
 */
export function plaintextAllowedHost(hostname) {
  const host = String(hostname ?? "").toLowerCase().replace(/^\[(.*)\]$/, "$1");
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host.includes(":")) return host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const octets = ipv4.slice(1, 5).map(Number);
    if (octets.some(part => !Number.isInteger(part) || part > 255)) return false;
    return octets[0] === 127 || octets[0] === 10 || (octets[0] === 169 && octets[1] === 254) || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
      || (octets[0] === 192 && octets[1] === 168) || (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127);
  }
  return !host.includes(".");
}
