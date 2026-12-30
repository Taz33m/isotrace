import assert from "node:assert/strict";
import { analyzeHistory } from "../core/analyzer";
import { intervalHistory } from "./intervals";

console.log("case / non-seed transactions / realtime edges / cycle edges / analysis time");
for (const shape of ["serial", "overlap", "rolling", "stale", "waves"] as const) {
  for (const size of shape === "waves" ? [200, 400, 800] : [800, 12000]) {
    const history = intervalHistory(shape, size);
    const start = performance.now();
    const result = analyzeHistory(history);
    const elapsed = Math.round(performance.now() - start);
    console.log(shape, size, result.kindCounts.rt, result.cycles[0]?.edges.length ?? 0, elapsed, "ms");
    const expected =
      shape === "waves" ? (size * size) / 4 : shape === "overlap" ? 0 : shape === "rolling" ? 8 * (size - 8) - 28 : size - 1;
    assert.equal(result.kindCounts.rt, expected);
    assert.equal(result.ok, shape !== "stale");
    assert.equal(result.verdict.serializable.status, "pass");
    if (shape === "stale") {
      assert.equal(result.verdict.anomaly.label, "strict-stale-read");
      const cycle = result.cycles[0].edges;
      assert.equal(cycle.length, size);
      assert.ok(cycle.every((e, i) => e.to === cycle[(i + 1) % size].from));
    } else {
      assert.equal(result.orderWitness?.transactions.length, size + 1);
    }
  }
}
