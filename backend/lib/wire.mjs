// DNS wire format (for mDNS) and NetBIOS node status, as in the Android
// engine (DnsWire.java, NetBios.java).

export const TYPE_A = 1, TYPE_PTR = 12, TYPE_SRV = 33;

export function reverseName(a) {
  return `${a & 255}.${(a >>> 8) & 255}.${(a >>> 16) & 255}.${a >>> 24}.in-addr.arpa`;
}

export function ptrQuery(id, name, unicastResponse = false) {
  const labels = name.split(".").map((l) => Buffer.from(l, "utf8"));
  const out = [Buffer.from([id >> 8, id & 255, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0])];
  for (const l of labels) {
    if (l.length === 0 || l.length > 63) throw new Error(`bad label in ${name}`);
    out.push(Buffer.from([l.length]), l);
  }
  out.push(Buffer.from([0, 0, TYPE_PTR, unicastResponse ? 0x80 : 0, 1]));
  return Buffer.concat(out);
}

export const messageId = (m) => (m.length < 2 ? -1 : (m[0] << 8) | m[1]);

function readName(m, pos) {
  const labels = [];
  let p = pos, end = -1, jumps = 0;
  for (;;) {
    if (p >= m.length) throw new Error("truncated");
    const l = m[p];
    if (l === 0) { p++; break; }
    if ((l & 0xc0) === 0xc0) {
      if (p + 1 >= m.length || ++jumps > 16) throw new Error("bad pointer");
      if (end < 0) end = p + 2;
      p = ((l & 0x3f) << 8) | m[p + 1];
      continue;
    }
    if (l > 63 || p + 1 + l > m.length) throw new Error("bad label");
    labels.push(m.toString("utf8", p + 1, p + 1 + l));
    p += 1 + l;
  }
  return { name: labels.join("."), next: end < 0 ? p : end };
}

export function parseDns(m) {
  const out = [];
  try {
    if (m.length < 12) return out;
    const qd = m.readUInt16BE(4), total = m.readUInt16BE(6) + m.readUInt16BE(8) + m.readUInt16BE(10);
    let p = 12;
    for (let i = 0; i < qd; i++) p = readName(m, p).next + 4;
    for (let i = 0; i < total && p < m.length; i++) {
      const { name, next } = readName(m, p);
      p = next;
      if (p + 10 > m.length) break;
      const type = m.readUInt16BE(p), rdlen = m.readUInt16BE(p + 8), rd = p + 10;
      if (rd + rdlen > m.length) break;
      let data = null;
      if (type === TYPE_A && rdlen === 4) data = [...m.subarray(rd, rd + 4)].join(".");
      else if (type === TYPE_PTR) data = readName(m, rd).name;
      else if (type === TYPE_SRV && rdlen > 6) data = readName(m, rd + 6).name;
      out.push({ name, type, data });
      p = rd + rdlen;
    }
  } catch {
    // malformed: keep what was read
  }
  return out;
}

export function nodeStatusRequest(id) {
  const q = Buffer.alloc(50);
  q[0] = id >> 8; q[1] = id & 255; q[5] = 1; q[12] = 0x20;
  const raw = Buffer.alloc(16); raw[0] = 0x2a; // "*"
  for (let i = 0; i < 16; i++) {
    q[13 + 2 * i] = 0x41 + ((raw[i] >> 4) & 15);
    q[14 + 2 * i] = 0x41 + (raw[i] & 15);
  }
  q[47] = 0x21; q[49] = 1;
  return q;
}

export function parseNodeStatus(m) {
  try {
    if (m.length < 14 || (m[2] & 0x80) === 0 || m.readUInt16BE(6) < 1) return null;
    let p = readName(m, 12).next;
    if (m.readUInt16BE(p) !== 0x21) return null;
    p += 10;
    const count = m[p++];
    let unique = null, workstation = null;
    for (let i = 0; i < count; i++) {
      if (p + 18 > m.length) return null;
      const n = m.toString("latin1", p, p + 15).trim();
      const suffix = m[p + 15], group = (m[p + 16] & 0x80) !== 0;
      if (!group && n) {
        unique ??= n;
        if (suffix === 0) workstation ??= n;
      }
      p += 18;
    }
    let mac = null;
    if (p + 6 <= m.length) {
      const b = [...m.subarray(p, p + 6)];
      if (b.some((x) => x !== 0)) mac = b.map((x) => x.toString(16).padStart(2, "0")).join(":");
    }
    const name = workstation ?? unique;
    return name === null && mac === null ? null : { name, mac };
  } catch {
    return null;
  }
}
