// Scan-range check through the WASM core (na_parse_range), so the browser,
// the Android WebView and both engines accept exactly the same ranges.
const ERRORS = {
  1: "Not a valid range. Use 192.168.1.0/24, 192.168.1.10-192.168.1.50, 192.168.1.10-50 or one address.",
  2: "Only private (10.x, 172.16-31.x, 192.168.x), link-local (169.254.x) or loopback (127.x) addresses can be scanned.",
  3: "Too many addresses. One scan covers at most 1024 addresses (a /22).",
  4: "The end of the range comes before the start.",
  5: "The range crosses from one private block into another.",
};

const fmt = (a) => [a >>> 24, (a >>> 16) & 255, (a >>> 8) & 255, a & 255].join(".");

export function checkRange(core, text) {
  if (!core || typeof core.na_parse_range !== "function") return null; // engine still validates
  const bytes = new TextEncoder().encode(String(text));
  if (bytes.length > core.na_buffer_capacity()) return { ok: false, message: ERRORS[1] };
  new Uint8Array(core.memory.buffer, core.na_buffer_ptr(), bytes.length).set(bytes);
  const code = core.na_parse_range(bytes.length);
  if (code !== 0) return { ok: false, code, message: ERRORS[code] || ERRORS[1] };
  const first = core.na_range_first() >>> 0, last = core.na_range_last() >>> 0;
  const count = core.na_range_count() >>> 0;
  return { ok: true, first: fmt(first), last: fmt(last), count };
}

export const ENGINE_ERRORS = {
  syntax: ERRORS[1], public: ERRORS[2], too_large: ERRORS[3], reversed: ERRORS[4], spans_blocks: ERRORS[5],
  busy: "A scan is already running.", empty: "There are no listed devices to refresh.",
};
