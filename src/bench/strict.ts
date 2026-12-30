import assert from "node:assert/strict";
import { analyzeHistory } from "../core/analyzer";
import { predicateHistory, hotHistory, intervalHistory } from "./intervals";

// Run one 1,600-transaction case in a fresh process for peak RSS.
const single = process.argv[2];
if (single && !["waves", "hot"].includes(single)) throw new Error("Expected waves or hot");
console.log("case / non-seed transactions / realtime links / cycle edges / analysis time");
for (const shape of ["serial", "overlap", "rolling", "stale", "waves", "wave-stale"] as const) {
  if (single && shape !== single) continue;
  for (const size of single ? [1600] : shape === "waves" ? [200, 400, 800, 1600, 12000, 50000] : [800, 12000]) {
    const history = intervalHistory(shape, size);
    const start = performance.now();
    const result = analyzeHistory(history);
    const elapsed = Math.round(performance.now() - start);
    const links = result.realtime?.links ?? result.kindCounts.rt;
    console.log(shape, size, links, result.cycles[0]?.edges.length ?? 0, elapsed, "ms");
    const stale = shape === "stale" || shape === "wave-stale";
    if (shape === "waves" || shape === "wave-stale") {
      assert.equal(result.realtime?.pairs, (size * size) / 4);
      assert.equal(links, size);
      assert.equal(result.realtime?.barriers.length, 1);
    } else if (shape === "rolling") {
      assert.equal(result.realtime?.pairs, ((size - 8) * (size - 7)) / 2);
      assert.equal(links, 3 * (size - 8) - 1);
    } else assert.equal(links, shape === "overlap" ? 0 : size - 1);
    assert.equal(result.ok, !stale);
    assert.equal(result.verdict.serializable.status, "pass");
    if (stale) {
      assert.equal(result.verdict.anomaly.label, "strict-stale-read");
      const cycle = result.cycles[0].edges;
      assert.equal(cycle.length, shape === "wave-stale" ? 2 : size);
      assert.ok(cycle.every((e, i) => e.to === cycle[(i + 1) % cycle.length].from));
    } else {
      const order = result.orderWitness!.transactions;
      assert.equal(order.length, size + 1);
      // Check every implied predecessor via the largest rank in each prefix.
      const ranks = new Map(order.map((id, i) => [id, i]));
      let prefix = 0;
      let latest = -1;
      for (const tx of history.transactions.slice(1)) {
        while (prefix < tx.begin!) latest = Math.max(latest, ranks.get("T" + ++prefix)!);
        assert.ok(ranks.get(tx.id)! > latest);
      }
    }
  }
}

// Hold realtime fixed and vary the number of readers and later writers
// sharing a key. These are real data dependencies, outside the timeline.
if (single !== "waves") console.log("hot key / non-seed transactions / rw edges / analysis time");
for (const size of single === "waves" ? [] : single === "hot" ? [1600] : [200, 400, 800, 12000, 50000]) {
  const history = hotHistory(size);
  const start = performance.now();
  const result = analyzeHistory(history);
  console.log("hot", size, result.kindCounts.rw, Math.round(performance.now() - start), "ms");
  assert.equal(result.realtime?.links, size);
  assert.equal(result.kindCounts.rw, size / 2);
  assert.equal(result.kindCounts.ww, size / 2);
  assert.ok(result.edges.every((e) => e.kind !== "rw" || e.to === "T" + (size / 2 + 1)));
  assert.ok(result.ok);
}

if (single) console.log("Peak process RSS", Math.round(process.resourceUsage().maxRSS / 1024), "MiB");

// Distinct rows share no version chain. Preserve every row-level proof.
if (!single) {
  console.log("predicate / non-seed transactions / prw edges / analysis time");
  for (const size of [100, 200, 400, 12000, 50000]) {
    const history = predicateHistory(size);
    const start = performance.now();
    const result = analyzeHistory(history);
    console.log("predicate", size, result.kindCounts.prw, Math.round(performance.now() - start), "ms");
    assert.equal(result.kindCounts.prw, size / 2);
    assert.equal(result.predicateGroups?.[0].length, size / 2);
    assert.ok(result.edges.every((e) => e.kind !== "prw" || e.predicateProof));
    assert.ok(result.ok);
  }
}

if (!single) {
  // Different thresholds all match, but must keep their own evidence.
  for (const size of [100, 200, 400]) {
    const history = predicateHistory(size);
    for (const [i, tx] of history.transactions.entries()) {
      const op = tx.ops[0];
      if (op.type === "predicate-read") op.predicate = { column: "id", op: ">", value: i };
    }
    const start = performance.now();
    const result = analyzeHistory(history);
    console.log("distinct", size, result.kindCounts.prw, Math.round(performance.now() - start), "ms");
    assert.equal(result.kindCounts.prw, (size * size) / 4);
    assert.ok(result.ok);
  }
}
