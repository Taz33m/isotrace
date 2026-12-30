import { analyzeHistory } from "../src/core/analyzer";
import { validateAnalysisReportArtifact } from "../src/core/artifacts";
import { makeAnalysisReport } from "../src/core/report";
import { expect, it } from "vitest";
import { predicateCohorts, expandReaderOrder } from "../src/core/cohorts";
import type { Transaction } from "../src/core/types";

function reader(id: string, commit: number, begin = 0): Transaction {
  return {
    id,
    commit,
    begin,
    ops: [{ type: "predicate-read", table: "items", predicate: { column: "active", op: "=", value: true }, returnedRows: [] }],
  };
}

it("isolates time boundaries, zero-length readers and transactions with extra operations", () => {
  const mixed = reader("mixed", 5);
  mixed.ops.push({ type: "write", key: "x", value: true });
  const groups = predicateCohorts([reader("A", 1), reader("B", 2), reader("C", 3, 1), reader("D", 4, 4), mixed]);
  expect(groups).toEqual([["A", "B"]]);
  expect(expandReaderOrder(["P", "B", "W", "A"], groups)).toEqual(["P", "A", "B", "W"]);
});

// Repeating a read leaves the edge set unchanged after deduplication and
// forces the explicit path because the reader is no longer single-op.
it("matches ungrouped reads across staggered commits and strict cycles", () => {
  for (let start = 0; start <= 4; start++)
    for (let begin = 0; begin <= 8; begin++)
      for (const strict of [true, false]) {
        const readers = [reader("Z", 5, start), reader("A", 7, start), reader("B", 10, start)];
        const transactions: Transaction[] = [
          { id: "P", begin: 0, commit: 2, ops: [{ type: "read", key: "x", from: "W", value: true }] },
          ...readers,
          {
            id: "W",
            begin,
            commit: 9,
            ops: [{ type: "write", key: "x", value: true, table: "items", rowId: "a", fields: { active: true } }],
          },
        ];
        const history = { name: "proof", description: "staggered readers", transactions };
        const compact = analyzeHistory(history, { strict });
        const explicit = analyzeHistory(
          {
            ...history,
            transactions: transactions.map((tx) => (readers.includes(tx) ? { ...tx, ops: tx.ops.concat(tx.ops) } : tx)),
          },
          { strict },
        );
        expect(compact.predicateGroups).toEqual([["Z", "A", "B"]]);
        expect(explicit.kindCounts.prw).toBe(3);
        expect(compact.ok).toBe(explicit.ok);
        expect(compact.verdict.strictSerializable.status).toBe(explicit.verdict.strictSerializable.status);
        if (compact.ok) {
          const order = compact.orderWitness!.transactions;
          expect(order.slice().sort()).toEqual(transactions.map((tx) => tx.id).sort());
          expect(explicit.edges.every((e) => order.indexOf(e.from) < order.indexOf(e.to))).toBe(true);
        } else {
          expect(
            compact.cycles[0].edges.every((e) =>
              explicit.edges.some((x) => x.from === e.from && x.to === e.to && x.kind === e.kind),
            ),
          ).toBe(true);
        }
        if (start === 2 && begin === 0 && strict) {
          const report = makeAnalysisReport({
            argv: [],
            cwd: ".",
            inputPath: "case.json",
            inputBytes: Buffer.from(JSON.stringify(history)),
            result: compact,
          });
          expect(validateAnalysisReportArtifact(JSON.parse(JSON.stringify(report))).result.predicateGroups).toEqual(
            compact.predicateGroups,
          );
        }
      }
});
