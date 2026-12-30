import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const { rows } = JSON.parse(readFileSync(process.argv[2] ?? new URL("./measurements.json", import.meta.url)));
console.log("workload n variant median-ms [Q1 Q3] median-MiB edges links");
for (const [key, list] of Object.entries(Object.groupBy(rows, (r) => [r.shape, r.n, r.variant].join(" ")))) {
  assert.equal(new Set(list.map((r) => r.run)).size, 7);
  const values = (field) => list.map((r) => r[field]).sort((a, b) => a - b);
  const time = values("ms");
  console.log(
    key,
    ...[3, 1, 5].map((i) => time[i].toFixed(1)),
    Math.round(values("mib")[3]),
    list[0].edges,
    list[0].links,
  );
}
