import { hotHistory } from "../src/bench/intervals";
import { expect, it } from "vitest";
import { analyzeHistory } from "../src/core/analyzer";
import type { History, Transaction } from "../src/core/types";

type Pair = { from: string; to: string };
function closure(ids: string[], pairs: Pair[]) {
  const paths = new Set(pairs.map((p) => p.from + "/" + p.to));
  for (const k of ids)
    for (const i of ids)
      for (const j of ids) {
        if (paths.has(i + "/" + k) && paths.has(k + "/" + j)) paths.add(i + "/" + j);
      }
  return paths;
}

it("preserves all-pairs reachability for mixed versions, read-modify-write and self reads", () => {
  let seed = 29;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let passes = 0;
  for (let run = 0; run < 240; run++) {
    const txs: Transaction[] = [];
    const writers = new Map<string, string[]>();
    const full: Pair[] = [];
    const add = (from: string, to: string) => {
      if (from !== to) full.push({ from, to });
    };
    for (let i = 0; i < 10; i++) {
      const id = "T" + i;
      const tx: Transaction = { id, commit: i, begin: i - 1, ops: [] };
      txs.push(tx);
      for (const key of ["a", "b", "c"]) {
        const chain = writers.get(key) ?? [];
        if (!i || rand() < 0.6) {
          for (const from of chain) add(from, id);
          chain.push(id);
          writers.set(key, chain);
          tx.ops.push({ type: "write", key, value: 1 });
        }
      }
    }
    for (const tx of txs.slice(1)) {
      const key = rand() < 0.5 ? "a" : "b";
      const chain = writers.get(key)!;
      const source = run % 3 === 0 ? chain.filter((id) => id <= tx.id).at(-1)! : chain[Math.floor(rand() * chain.length)];
      tx.ops.push({ type: "read", key, from: source, value: 1 });
      add(source, tx.id);
      for (const later of chain.slice(chain.indexOf(source) + 1)) add(tx.id, later);
    }
    const history: History = { name: "mixed", description: "mixed versions", transactions: txs.slice().reverse() };
    const ids = txs.map((t) => t.id);
    const result = analyzeHistory(history);
    const reference = closure(ids, full);
    expect(closure(ids, result.edges)).toEqual(reference);
    expect(result.ok).toBe(!ids.some((id) => reference.has(id + "/" + id)));
    if (result.ok) {
      passes++;
      const order = result.orderWitness!.transactions;
      expect(full.every((e) => order.indexOf(e.from) < order.indexOf(e.to))).toBe(true);
    } else
      for (const witness of result.cycles) {
        expect(
          witness.edges.every(
            (e, i) =>
              e.to === witness.edges[(i + 1) % witness.edges.length].from && full.some((p) => p.from === e.from && p.to === e.to),
          ),
        ).toBe(true);
      }
  }
  expect(passes).toBeGreaterThanOrEqual(80);
  expect(passes).toBeLessThan(240);
});

it("does not double count predicate conflicts implied by point reads", () => {
  const key = "items/a/active";
  const history: History = {
    name: "mixed",
    description: "point and predicate reads",
    transactions: [
      { id: "T0", ops: [{ type: "write", key, value: false }] },
      {
        id: "R",
        ops: [
          { type: "read", key, from: "T0", value: false },
          { type: "predicate-read", table: "items", predicate: { column: "active", op: "=", value: true }, returnedRows: [] },
        ],
      },
      ...["A", "B", "C"].map((id) => ({
        id,
        ops: [{ type: "write" as const, key, value: true, table: "items", rowId: "a", fields: { active: true } }],
      })),
    ],
  };
  const result = analyzeHistory(history);
  expect(result.kindCounts.rw).toBe(1);
  expect(result.kindCounts.prw).toBe(0);
});

it("keeps a real stale-read proof when a dense writer wave precedes all readers", () => {
  const history = hotHistory(1600);
  for (let i = 1; i <= 800; i++) {
    const reader = history.transactions[i],
      writer = history.transactions[i + 800];
    [reader.ops, writer.ops] = [writer.ops, reader.ops];
  }
  const strict = analyzeHistory(history);
  expect(strict.verdict.serializable.status).toBe("pass");
  expect(strict.verdict.strictSerializable.status).toBe("fail");
  expect(strict.kindCounts.rw).toBe(800);
  expect(strict.cycles[0].edges.some((e) => e.kind === "rw" && e.to === "T1")).toBe(true);
  expect(strict.cycles[0].edges.some((e) => e.kind === "rt")).toBe(true);
});
