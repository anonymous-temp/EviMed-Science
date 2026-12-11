#!/usr/bin/env node
/**
 * Render the nginx real-client-address trust for this deployment's reverse entry (B1-3b).
 *
 *   node scripts/ops/render-nginx-real-ip.mjs <entry-address-or-cidr>... [--output <file>]
 *
 * Fills deploy/web/nginx/evimed-real-ip.conf.template. Every argument must be an IPv4/IPv6 address or a CIDR range; the
 * address is the only thing that decides who may state a reader's address, so a value that is not an address (anything
 * with a space, `;`, a newline, a name), an empty list, and a range wider than a /8 (IPv4) or /32 (IPv6) are refused
 * and nothing is written.
 */
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const template = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../deploy/web/nginx/evimed-real-ip.conf.template");

/** @param {string} value @returns {string} the normalised address or range; throws on anything else */
export function entryAddress(value) {
  const [address, prefix, ...extra] = String(value).split("/");
  const family = net.isIP(address);
  if (extra.length || !family) throw new Error(`nginx_real_ip_invalid_address: ${JSON.stringify(value)}`);
  if (prefix === undefined) return address;
  const widest = family === 4 ? 8 : 32, longest = family === 4 ? 32 : 128;
  if (!/^[0-9]{1,3}$/.test(prefix) || Number(prefix) > longest) throw new Error(`nginx_real_ip_invalid_prefix: ${JSON.stringify(value)}`);
  if (Number(prefix) < widest) throw new Error(`nginx_real_ip_range_too_wide: ${JSON.stringify(value)}`);
  return `${address}/${Number(prefix)}`;
}

/** @param {string[]} addresses */
export function renderRealIp(addresses, text = fs.readFileSync(template, "utf8")) {
  if (addresses.length === 0) throw new Error("nginx_real_ip_no_entry_address: name the reverse entry's address");
  return text.replace(/^__SET_REAL_IP_FROM__$/m, () => addresses.map((value) => `set_real_ip_from ${entryAddress(value)};`).join("\n"));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const at = args.indexOf("--output");
    const output = at >= 0 ? args[at + 1] : null;
    if (at >= 0 && !output) throw new Error("--output needs a file");
    const rendered = renderRealIp(args.filter((_, index) => at < 0 || (index !== at && index !== at + 1)));
    if (output) fs.writeFileSync(output, rendered, { mode: 0o644 }); else process.stdout.write(rendered);
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exit(1); }
}
