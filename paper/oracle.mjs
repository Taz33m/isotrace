// Exhaustive permutation oracle for a bounded mixed workload.
// Run with node --import tsx paper/oracle.mjs
import assert from "node:assert/strict";
import { analyzeHistory } from "../src/core/analyzer.ts";

function* permutations(ids) {
  if (!ids.length) yield [];
  for (const id of ids) for (const tail of permutations(ids.filter((x) => x !== id))) yield [id, ...tail];
}
const orders = [...permutations(["P", "R", "S", "A", "B"])];
const stats = { histories: 0, serialPass: 0, strictPass: 0, strictOnlyFailures: 0, cycles: 0, orders: 0 };
for (const start of [0, 1, 2, 3])
  for (const a of [0, 2, 3, 4, 5])
    for (const b of [0, 2, 4, 5, 6])
      for (const from of ["T0", "A", "B"])
        for (let mask = 0; mask < 4; mask++)
          for (const feedback of [false, true]) {
            const reader = (id, commit) => ({
              id,
              begin: start,
              commit,
              ops: [
                {
                  type: "predicate-read",
                  table: "items",
                  predicate: { column: "active", op: "=", value: true },
                  returnedRows: [],
                },
              ],
            });
            const writer = (id, begin, commit, active) => ({
              id,
              begin,
              commit,
              ops: [
                { type: "write", key: "gate", value: id },
                {
                  type: "write",
                  key: "items/" + id + "/active",
                  value: active,
                  table: "items",
                  rowId: id,
                  fields: { active },
                },
              ],
            });
            const txs = [
              { id: "P", begin: 0, commit: 2, ops: [{ type: "read", key: "gate", value: from, from }] },
              reader("R", 3),
              reader("S", 4),
              writer("A", a, 5, !!(mask & 1)),
              writer("B", b, 6, !!(mask & 2)),
            ];
            if (feedback) {
              txs[0].ops.push({ type: "write", key: "ack", value: 1 });
              txs[4].ops.push({ type: "read", key: "ack", value: 1, from: "P" });
            }
            const history = {
              name: "mixed",
              description: "two predicate reads and one point read",
              transactions: [
                { id: "T0", commit: 0, ops: [{ type: "write", key: "gate", value: "T0" }] },
                ...txs.slice().reverse(),
              ],
            };
            stats.histories++;
            let serial = false;
            for (const strict of [false, true]) {
              // Construct primitive constraints without the analyzer's graph routines.
              const required = [["A", "B"]];
              if (feedback) required.push(["P", "B"]);
              if (from !== "T0") required.push([from, "P"]);
              if (from === "T0") required.push(["P", "A"]);
              if (from !== "B") required.push(["P", "B"]);
              for (const r of ["R", "S"]) {
                if (mask & 1) required.push([r, "A"]);
                if (mask & 2) required.push([r, "B"]);
              }
              if (strict)
                for (const x of txs)
                  for (const y of txs) if (x !== y && x.commit <= y.begin) required.push([x.id, y.id]);
              const valid = orders.filter((o) => required.every(([x, y]) => o.indexOf(x) < o.indexOf(y)));
              const result = analyzeHistory(history, { strict });
              assert.equal(result.ok, valid.length > 0);
              if (strict) {
                stats.strictPass += Number(result.ok);
                stats.strictOnlyFailures += Number(serial && !result.ok);
              } else {
                serial = result.ok;
                stats.serialPass += Number(serial);
              }
              if (result.ok) {
                const o = result.orderWitness.transactions;
                assert.equal(o.length, 6);
                assert.ok(valid.some((v) => v.join() === o.filter((x) => x !== "T0").join()));
                assert.ok(o.indexOf("T0") < o.indexOf("A"));
                if (from === "T0") assert.ok(o.indexOf("T0") < o.indexOf("P"));
                stats.orders++;
              } else {
                assert.ok(result.cycles.length);
                for (const { edges } of result.cycles) {
                  assert.ok(edges.length);
                  edges.forEach((e, i) => {
                    assert.equal(e.to, edges[(i + 1) % edges.length].from);
                    assert.ok(required.some(([x, y]) => x === e.from && y === e.to));
                  });
                  stats.cycles++;
                }
              }
            }
          }
console.log(stats);

// Document the scope boundary separately from the permutation oracle.
// This transaction violates read-your-writes under ordinary local semantics.
const boundary = analyzeHistory(
  {
    name: "local-read",
    description: "reads the old value after its own write",
    transactions: [
      { id: "T0", commit: 0, ops: [{ type: "write", key: "x", value: 0 }] },
      {
        id: "T1",
        begin: 1,
        commit: 2,
        ops: [
          { type: "write", key: "x", value: 1 },
          { type: "read", key: "x", value: 0, from: "T0" },
        ],
      },
    ],
  },
  { strict: true },
);
console.log("Local-read boundary case, graph accepts:", boundary.ok);
