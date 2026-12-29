// Writes the map pictures for the mock-ups with the real core (topology feature).
// Usage: node gen.mjs <netadmin_core.wasm> <out dir>
import { readFileSync, writeFileSync } from "node:fs";
import { loadCore } from "../../web/js/lib/core.js";
import { latest } from "./sample.mjs";
const [wasm, out] = process.argv.slice(2);
const core = await loadCore(new Uint8Array(readFileSync(wasm)));
const views = {
  "map-light": { cols: 2 },
  "map-selected": { cols: 2, selected: "wlan0|192.168.1.0/24/192.168.1.31" },
  "map-dark": { cols: 2, dark: true },
  "map-tablet": { cols: 3, selected: "wlan0|192.168.1.0/24/192.168.1.31" },
  "map-inferred": { cols: 2, showInferred: true },
};
const model = core.call("topo.build", { scans: latest, cols: 2 });
const ids = model.nodes.map((n) => `${n.id} ${n.role} ${n.label}`);
for (const [name, o] of Object.entries(views)) {
  const r = core.call("topo.view", { scans: latest, cols: o.cols, dark: !!o.dark, selected: o.selected, showInferred: !!o.showInferred });
  writeFileSync(`${out}/${name}.svg`, r.svg);
}
writeFileSync(`${out}/nodes.txt`, ids.join("\n") + "\n");
const det = core.call("topo.details", { scans: latest, cols: 2, id: "wlan0|192.168.1.0/24/192.168.1.31" });
writeFileSync(`${out}/details-nas.json`, JSON.stringify(det, null, 2));
console.log("ok", Object.keys(views).length, "maps");
