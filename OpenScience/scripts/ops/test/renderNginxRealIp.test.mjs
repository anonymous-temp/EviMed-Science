// B1-3b: the real-client-address trust ships with the nginx templates, the entry address a render-time variable.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { entryAddress, renderRealIp } from "../render-nginx-real-ip.mjs";

const deploy = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../deploy/web/nginx");
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

test("B1-3b: the site includes the rendered trust and the template holds no address of its own (pinned: one shared bucket)", async () => {
  const conf = await readFile(path.join(deploy, "evimed-science.conf"), "utf8");
  assert.match(conf, /^\s*include \/etc\/nginx\/snippets\/evimed-real-ip\*\.conf;$/m, "an uncommented include, silent when absent");
  assert.doesNotMatch(conf, /^\s*set_real_ip_from /m, "the address is rendered, not written in the site");
  const template = await readFile(path.join(deploy, "evimed-real-ip.conf.template"), "utf8");
  assert.doesNotMatch(template, /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/, "no address literal in the repository");
  const out = renderRealIp(["203.0.113.7", "2001:db8::1", "10.0.0.0/16"], template);
  assert.match(out, /^set_real_ip_from 203\.0\.113\.7;$/m);
  assert.match(out, /^set_real_ip_from 2001:db8::1;$/m);
  assert.match(out, /^set_real_ip_from 10\.0\.0\.0\/16;$/m);
  assert.match(out, /^real_ip_header X-Forwarded-For;$/m);
  assert.match(out, /^real_ip_recursive on;$/m);
  assert.doesNotMatch(out, /__SET_REAL_IP_FROM__/);
});

test("B1-3b: generated valid addresses render as exactly one directive each; generated injections and wide ranges are refused", () => {
  const next = rng(7);
  for (let i = 0; i < 300; i += 1) {
    const v4 = [1, 2, 3, 4].map(() => Math.floor(next() * 256)).join(".");
    const prefix = 8 + Math.floor(next() * 25);
    const value = next() < 0.5 ? v4 : `${v4}/${prefix}`;
    assert.equal(renderRealIp([value], "__SET_REAL_IP_FROM__\n").trim(), `set_real_ip_from ${value};`);
    const hostile = [`${v4}; allow all`, `${v4}\nset_real_ip_from 0.0.0.0/0`, `${v4} `, `evil.example.org`, `${v4}/${Math.floor(next() * 8)}`, `${v4}/33`, `${v4}/-1`, `${v4}/8/8`];
    for (const bad of hostile) assert.throws(() => entryAddress(bad), /nginx_real_ip_/, JSON.stringify(bad));
  }
  assert.throws(() => renderRealIp([]), /no_entry_address/, "an empty list is a refusal, not a silently empty trust");
});
