// Runs the same self-test the dashboard runs, under Node, against a built
// .wasm file. Exits non-zero if any check fails. Usage:
//   node scripts/test-wasm.mjs [path/to/netadmin_core.wasm]
import { readFile, writeFile } from "node:fs/promises";
import { instantiateCore, runSelfTest } from "../web/js/selftest.js";
import { APP_VERSION } from "../web/js/version.js";

const path = process.argv[2] || "dist/wasm/netadmin_core.wasm";
const bytes = await readFile(path);
const core = await instantiateCore(new Uint8Array(bytes));
const report = runSelfTest(core, APP_VERSION);

for (const r of report.results) {
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}  expected=${r.expected} actual=${r.actual}`);
}
console.log(`\n${report.passed}/${report.total} passed in ${report.durationMs.toFixed(2)} ms ` +
  `(wasm ${bytes.length} bytes, node ${process.version})`);

if (process.env.WASM_TEST_REPORT) {
  await writeFile(process.env.WASM_TEST_REPORT, JSON.stringify(
    { wasmBytes: bytes.length, node: process.version, ...report }, null, 2));
}
process.exit(report.failed === 0 ? 0 : 1);
