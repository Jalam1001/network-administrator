// WASM core loader and self-test. Shared by the browser dashboard, the
// Android WebView (same files) and the Node test run in CI
// (scripts/test-wasm.mjs). Expected values are fixed published test vectors,
// not values computed by this file, except for one cross-check against an
// independent JavaScript CRC-32.

const ERR_TOO_LARGE = 0xffffffff;

export async function instantiateCore(source) {
  // source: a fetch() Response, an ArrayBuffer, or a Uint8Array.
  if (typeof Response !== "undefined" && source instanceof Response) {
    if (!source.ok) throw new Error(`WASM fetch failed: HTTP ${source.status}`);
    const type = source.headers.get("content-type") || "";
    if (WebAssembly.instantiateStreaming && type.startsWith("application/wasm")) {
      const { instance } = await WebAssembly.instantiateStreaming(source, {});
      return instance.exports;
    }
    source = await source.arrayBuffer();
  }
  const { instance } = await WebAssembly.instantiate(source, {});
  return instance.exports;
}

function writeInput(core, bytes) {
  const cap = core.na_buffer_capacity();
  if (bytes.length > cap) throw new Error(`input ${bytes.length} > buffer ${cap}`);
  new Uint8Array(core.memory.buffer, core.na_buffer_ptr(), bytes.length).set(bytes);
  return bytes.length;
}

const hex = (n, width = 8) => "0x" + (n >>> 0).toString(16).padStart(width, "0");

function jsCrc32(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) {
    crc ^= b;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function prng(seed, n) {
  // xorshift32, deterministic so failures are reproducible.
  const out = new Uint8Array(n);
  let x = seed >>> 0;
  for (let i = 0; i < n; i++) {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
}

export function runSelfTest(core, expectedVersion) {
  const results = [];
  const check = (name, expected, fn, fmt = String) => {
    let actual, ok = false, error = null;
    try {
      actual = fn();
      ok = actual === expected;
    } catch (e) {
      error = String(e && e.message || e);
    }
    results.push({
      name,
      expected: fmt(expected),
      actual: error ? `error: ${error}` : fmt(actual),
      ok,
    });
  };

  const started = (globalThis.performance || Date).now();
  const [maj, min, pat] = expectedVersion.split(".").map(Number);
  const packed = (maj << 16) | (min << 8) | pat;
  const verFmt = (v) => `${v >>> 16}.${(v >>> 8) & 0xff}.${v & 0xff}`;

  check("Core version matches app version", packed, () => core.na_version(), verFmt);
  check("add(2, 40)", 42, () => core.na_add(2, 40));
  check("add(i32 max, 1) wraps", -2147483648, () => core.na_add(2147483647, 1));
  check("CRC-32 of \"123456789\" (standard check value)", 0xcbf43926,
    () => core.na_crc32(writeInput(core, new TextEncoder().encode("123456789"))) >>> 0, hex);
  check("Internet checksum, RFC 1071 example", 0x220d,
    () => core.na_internet_checksum(writeInput(core,
      Uint8Array.of(0x00, 0x01, 0xf2, 0x03, 0xf4, 0xf5, 0xf6, 0xf7))), (n) => hex(n, 4));
  const ipv4 = Uint8Array.of(0x45, 0x00, 0x00, 0x73, 0x00, 0x00, 0x40, 0x00, 0x40, 0x11,
    0x00, 0x00, 0xc0, 0xa8, 0x00, 0x01, 0xc0, 0xa8, 0x00, 0xc7);
  check("Internet checksum, sample IPv4 header", 0xb861,
    () => core.na_internet_checksum(writeInput(core, ipv4)), (n) => hex(n, 4));
  check("IPv4 header with checksum filled in verifies to 0", 0x0000, () => {
    const h = ipv4.slice(); h[10] = 0xb8; h[11] = 0x61;
    return core.na_internet_checksum(writeInput(core, h));
  }, (n) => hex(n, 4));
  const random = prng(0x1234abcd, 4096);
  check("CRC-32 of 4 KiB matches independent JS implementation", jsCrc32(random),
    () => core.na_crc32(writeInput(core, random)) >>> 0, hex);
  check("Oversized length is rejected", ERR_TOO_LARGE,
    () => core.na_crc32(core.na_buffer_capacity() + 1) >>> 0, hex);

  const durationMs = (globalThis.performance || Date).now() - started;
  const passed = results.filter((r) => r.ok).length;
  return { passed, failed: results.length - passed, total: results.length, durationMs, results };
}
