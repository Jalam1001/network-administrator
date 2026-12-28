// Shared helpers for the JavaScript tests: load the built WASM core, build
// DNS and NetBIOS answers, and run fake UDP servers on loopback addresses.
import { readFileSync, existsSync } from "node:fs";
import dgram from "node:dgram";
import { loadCore } from "../../web/js/lib/core.js";

export async function core() {
  const p = ["build/netadmin_core.wasm", "dist/wasm/netadmin_core.wasm"].find((x) => existsSync(x));
  if (!p) throw new Error("build the core first: sh scripts/build-wasm.sh");
  return loadCore(new Uint8Array(readFileSync(p)));
}

const u16 = (o, v) => o.push((v >> 8) & 255, v & 255);

function nameAt(o, n, seen, base) {
  let rest = n;
  while (rest) {
    if (seen.has(rest)) {
      const p = seen.get(rest);
      o.push(0xc0 | (p >> 8), p & 255);
      return;
    }
    seen.set(rest, base + o.length);
    const dot = rest.indexOf(".");
    const label = dot < 0 ? rest : rest.slice(0, dot);
    o.push(label.length, ...Buffer.from(label));
    rest = dot < 0 ? "" : rest.slice(dot + 1);
  }
  o.push(0);
}

/** A DNS response with records [name, type, data]; type 1 = A, 12 = PTR. */
export function dnsResponse(id, records) {
  const o = [];
  u16(o, id); u16(o, 0x8400); u16(o, 0); u16(o, records.length); u16(o, 0); u16(o, 0);
  const seen = new Map();
  for (const [name, type, data] of records) {
    const t = []; nameAt(t, name, seen, o.length); o.push(...t);
    u16(o, type); u16(o, 0x8001); u16(o, 0); u16(o, 120);
    if (type === 1) { u16(o, 4); o.push(...data.split(".").map(Number)); } else {
      const d = []; nameAt(d, data, seen, o.length + 2); u16(o, d.length); o.push(...d);
    }
  }
  return Buffer.from(o);
}

export function netbiosResponse(id, names, mac) {
  const o = [];
  u16(o, id); u16(o, 0x8400); u16(o, 0); u16(o, 1); u16(o, 0); u16(o, 0);
  o.push(0x20, ...Buffer.from("CK" + "A".repeat(30)), 0);
  u16(o, 0x21); u16(o, 1); u16(o, 0); u16(o, 0); u16(o, 1 + 18 * names.length + 6 + 40);
  o.push(names.length);
  for (const [n, suffix, group] of names) {
    o.push(...Buffer.from(n.padEnd(15, " ")), suffix, group ? 0x84 : 0x04, 0);
  }
  o.push(...mac, ...new Array(40).fill(0));
  return Buffer.from(o);
}

/** A UDP server on addr that answers each datagram with answer(msg). Also answers from `stray` if given. */
export function udpServer(addr, answer, stray = null) {
  return new Promise((resolve) => {
    const s = dgram.createSocket("udp4");
    s.on("message", (msg, r) => {
      const a = answer(msg);
      if (!a) return;
      s.send(a, r.port, r.address);
      if (stray) stray.send(a, r.port, r.address);
    });
    s.bind(0, addr, () => resolve(s));
  });
}

export const idOf = (msg) => (msg[0] << 8) | msg[1];
