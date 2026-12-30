import { describe, expect, it } from "vitest";
import { analyzeHistory } from "../src/core/analyzer";
import type { History, Transaction } from "../src/core/types";

// Every integral start in [0, commit], including simultaneous boundaries
// and zero-duration transactions. Commit order is unique by contract.
function* schedules(n: number, starts: number[] = []): Generator<number[]> {
  if (starts.length === n) {
    yield starts;
    return;
  }
  for (let begin = 0; begin <= starts.length + 1; begin++) {
    yield* schedules(n, [...starts, begin]);
  }
}

type Pair = { from: string; to: string };
function closure(ids: string[], edges: Pair[]) {
  const paths = new Set(edges.map((e) => e.from + "/" + e.to));
  for (const k of ids)
    for (const i of ids)
      for (const j of ids) {
        if (paths.has(i + "/" + k) && paths.has(k + "/" + j)) paths.add(i + "/" + j);
      }
  return paths;
}

describe("strict realtime reduction", () => {
  it("preserves the full timestamp relation, strict verdict and witnesses on every five-interval schedule", () => {
    let count = 0;
    for (const starts of schedules(5)) {
      const txs: Transaction[] = starts.map((begin, i) => ({
        id: "T" + (i + 1),
        begin,
        commit: i + 1,
        ops: [{ type: "write", key: "k" + i, value: 1 }],
      }));
      // A stale read can be serialized before the writer only when the timestamps allow it.
      txs[4].ops.unshift({ type: "read", key: "k0", value: 0, from: "T0" });
      const history: History = {
        name: "intervals",
        description: "Reversed input with ignored and seed transactions",
        transactions: [
          { id: "T0", commit: 0, ops: [{ type: "write", key: "k0", value: 0 }] },
          { id: "aborted", status: "aborted", ops: [{ type: "write", key: "x", value: 1 }] },
          ...txs.slice().reverse(),
        ],
      };
      const ids = ["T0", ...txs.map((t) => t.id)];
      const all = txs.flatMap((a) => txs.filter((b) => a !== b && a.commit! <= b.begin!).map((b) => ({ from: a.id, to: b.id })));
      const strict = analyzeHistory(history, { strict: true });
      const direct = strict.edges.filter((e) => e.kind === "rt");
      expect(closure(ids, direct)).toEqual(closure(ids, all));
      const covers = all.filter((e) => !all.some((a) => a.from === e.from && all.some((b) => b.from === a.to && b.to === e.to)));
      expect(direct.map(({ from, to }) => ({ from, to }))).toEqual(covers);
      const full = [...all, ...analyzeHistory(history).edges];
      const paths = closure(ids, full);
      expect(strict.ok).toBe(!ids.some((id) => paths.has(id + "/" + id)));
      if (strict.ok) {
        const order = strict.orderWitness!.transactions;
        expect(full.every((e) => order.indexOf(e.from) < order.indexOf(e.to))).toBe(true);
      } else {
        expect(strict.verdict.anomaly.label).toBe("strict-stale-read");
        const proof = strict.cycles[0].edges;
        expect(proof.every((e, i) => e.to === proof[(i + 1) % proof.length].from)).toBe(true);
      }
      count++;
    }
    expect(count).toBe(720);
  });
});
