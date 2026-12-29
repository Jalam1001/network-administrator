// Loads the shared Rust core (netadmin_core.wasm) and calls it. This is the
// only bridge between JavaScript and the core: an operation name and a JSON
// argument go in, a JSON answer comes out. Works in browsers, the Android
// WebView and Node (the local agent and the tests).

const enc = new TextEncoder();
const dec = new TextDecoder();

export class Core {
  constructor(instance, bytes) {
    this.x = instance.exports;
    this.bytes = bytes;
    this.info = this.call("core.info");
  }

  /** Run an operation. Throws if the core reports an error. */
  call(op, arg = {}) {
    const x = this.x;
    const o = enc.encode(op);
    const i = enc.encode(JSON.stringify(arg));
    const op_ptr = x.na_alloc(o.length);
    const in_ptr = x.na_alloc(i.length);
    try {
      new Uint8Array(x.memory.buffer, op_ptr, o.length).set(o);
      new Uint8Array(x.memory.buffer, in_ptr, i.length).set(i);
      const status = x.na_call(op_ptr, o.length, in_ptr, i.length);
      const out = dec.decode(new Uint8Array(x.memory.buffer, x.na_result_ptr(), x.na_result_len()));
      const v = JSON.parse(out);
      if (status !== 0) throw new Error(`core ${op}: ${v.error}`);
      return v;
    } finally {
      x.na_free(op_ptr, o.length);
      x.na_free(in_ptr, i.length);
    }
  }
}

/** Instantiate from bytes (Node, tests) or a fetch Response (browsers). */
export async function loadCore(source) {
  let bytes;
  if (source instanceof Uint8Array || source instanceof ArrayBuffer) {
    bytes = source.byteLength;
    const { instance } = await WebAssembly.instantiate(source, {});
    return new Core(instance, bytes);
  }
  const res = await source;
  if (!res.ok) throw new Error(`WASM core: HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(buf, {});
  return new Core(instance, buf.byteLength);
}
