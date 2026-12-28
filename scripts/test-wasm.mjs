// Runs the same self-test the dashboard runs, under Node, against a built
// .wasm file. Exits non-zero if any check fails. Usage:
//   node scripts/test-wasm.mjs [path/to/netadmin_core.wasm]
import { readFile, writeFile } from "node:fs/promises";
import { instantiateCore, runSelfTest } from "../web/js/selftest.js";
import { APP_VERSION } from "../web/js/version.js";
import { checkRange } from "../web/js/discovery/range.js";

const path = process.argv[2] || "dist/wasm/netadmin_core.wasm";
const bytes = await readFile(path);
const core = await instantiateCore(new Uint8Array(bytes));
const report = runSelfTest(core, APP_VERSION);

for (const r of report.results) {
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}  expected=${r.expected} actual=${r.actual}`);
}
// Scan-range checks: the shared vectors (tests/range-vectors.txt) that the
// Rust, Java and Node engines also run, here through the browser's code path.
const CODES = { syntax: 1, public: 2, too_large: 3, reversed: 4, spans_blocks: 5 };
const vectors = (await readFile(new URL("../tests/range-vectors.txt", import.meta.url), "utf8"))
  .split("\n").filter((l) => l.trim() && !l.startsWith("#"));
let rangePassed = 0;
for (const line of vectors) {
  const [input, want] = line.split("|").map((x) => x.trim());
  const w = want.split(/\s+/);
  const got = checkRange(core, input);
  const ok = w[0] === "ok"
    ? got.ok && got.first === w[1] && got.last === w[2] && got.count === Number(w[3])
    : !got.ok && got.code === CODES[w[1]];
  if (ok) rangePassed++;
  report.results.push({ name: `range "${input}"`, ok, expected: want,
    actual: got.ok ? `ok ${got.first} ${got.last} ${got.count}` : `err ${got.code}` });
  console.log(`${ok ? "PASS" : "FAIL"}  range "${input}"  expected=${want}`);
}
report.total += vectors.length;
report.passed += rangePassed;
report.failed += vectors.length - rangePassed;

console.log(`\n${report.passed}/${report.total} passed in ${report.durationMs.toFixed(2)} ms ` +
  `(wasm ${bytes.length} bytes, node ${process.version})`);

if (process.env.WASM_TEST_REPORT) {
  await writeFile(process.env.WASM_TEST_REPORT, JSON.stringify(
    { wasmBytes: bytes.length, node: process.version, ...report }, null, 2));
}
process.exit(report.failed === 0 ? 0 : 1);
