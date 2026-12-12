// IPv4 scan-range parsing for the local agent. Same rules as the Rust core
// (core/src/lib.rs) and the Android engine (IpRange.java), checked against
// tests/range-vectors.txt by backend/test/agent-test.mjs.

export const MAX_ADDRESSES = 1024;

const BLOCKS = [
  [0x0a000000, 8], // 10.0.0.0/8
  [0xac100000, 12], // 172.16.0.0/12
  [0xc0a80000, 16], // 192.168.0.0/16
  [0xa9fe0000, 16], // 169.254.0.0/16 link-local
  [0x7f000000, 8], // 127.0.0.0/8 loopback
];

export const mask = (p) => (p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0);

export function block(a) {
  return BLOCKS.findIndex(([base, p]) => ((a & mask(p)) >>> 0) === base);
}

export const isLocal = (a) => block(a) >= 0;

function octet(s) {
  if (!/^\d{1,3}$/.test(s) || (s.length > 1 && s[0] === "0")) return null;
  const v = Number(s);
  return v <= 255 ? v : null;
}

export function parseIpv4(s) {
  const parts = String(s).split(".");
  if (parts.length !== 4) return null;
  let v = 0;
  for (const p of parts) {
    const o = octet(p);
    if (o === null) return null;
    v = v * 256 + o;
  }
  return v;
}

export const formatIpv4 = (a) =>
  [a >>> 24, (a >>> 16) & 255, (a >>> 8) & 255, a & 255].join(".");

export class RangeError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function parseRange(text) {
  const t = String(text ?? "").trim();
  let first, last;
  if (t.includes("/")) {
    const [addr, p] = [t.slice(0, t.indexOf("/")).trim(), t.slice(t.indexOf("/") + 1).trim()];
    const a = parseIpv4(addr);
    if (a === null || !/^\d{1,2}$/.test(p) || Number(p) > 32) throw new RangeError("syntax");
    const pre = Number(p);
    const net = (a & mask(pre)) >>> 0;
    const bcast = (net | (~mask(pre) >>> 0)) >>> 0;
    [first, last] = pre <= 30 ? [net + 1, bcast - 1] : [net, bcast];
  } else if (t.includes("-")) {
    const i = t.indexOf("-");
    const a = parseIpv4(t.slice(0, i).trim());
    const b = t.slice(i + 1).trim();
    if (a === null) throw new RangeError("syntax");
    let e;
    if (b.includes(".")) e = parseIpv4(b);
    else {
      const o = octet(b);
      e = o === null ? null : a - (a % 256) + o;
    }
    if (e === null) throw new RangeError("syntax");
    if (e < a) throw new RangeError("reversed");
    [first, last] = [a, e];
  } else {
    const a = parseIpv4(t);
    if (a === null) throw new RangeError("syntax");
    first = last = a;
  }
  const b1 = block(first), b2 = block(last);
  if (b1 < 0 || b2 < 0) throw new RangeError("public");
  if (b1 !== b2) throw new RangeError("spans_blocks");
  if (last - first >= MAX_ADDRESSES) throw new RangeError("too_large");
  return { first, last, count: last - first + 1 };
}

export function suggestRange(addr, prefix) {
  if (!isLocal(addr)) return null;
  const p = prefix < 22 ? 24 : Math.min(prefix, 32);
  return `${formatIpv4((addr & mask(p)) >>> 0)}/${p}`;
}

export function rangeText(r) {
  return r.first === r.last ? formatIpv4(r.first) : `${formatIpv4(r.first)}-${formatIpv4(r.last)}`;
}
