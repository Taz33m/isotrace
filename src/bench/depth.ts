import assert from "node:assert/strict";
import { analyzeHistory } from "../core/analyzer";
import { sparseHistory } from "./sparse";

const n = 12000;
console.log("case / transactions / dependencies / witness edges / analysis time");
for (const shape of ["current", "stale", "independent"] as const) {
  const history = sparseHistory(shape, n);
  const start = performance.now();
  try {
    const result = analyzeHistory(history);
    console.log(
      shape,
      history.transactions.length,
      result.edges.length,
      result.cycles[0]?.edges.length ?? 0,
      Math.round(performance.now() - start),
      "ms",
    );
    assert.equal(result.ok, shape !== "stale");
    if (shape === "stale") {
      const witness = result.cycles[0].edges;
      assert.equal(witness.length, n);
      assert.ok(witness.some((e) => e.kind === "rw" && e.from === "T" + n && e.to === "T1" && e.key === "gate"));
      assert.ok(witness.every((e, i) => e.to === witness[(i + 1) % n].from));
    } else assert.equal(result.orderWitness?.transactions.length, n + 1);
  } catch (error) {
    console.error(shape, String(error).slice(0, 180));
    process.exitCode = 1;
  }
}
