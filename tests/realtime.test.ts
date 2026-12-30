import { addRealtime } from "../src/core/realtime";
import { intervalHistory } from "../src/bench/intervals";
import { validateAnalysisReportArtifact } from "../src/core/artifacts";
import { makeAnalysisReport } from "../src/core/report";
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
      // Force the same checkpoint path on tiny inputs, where auto mode
      // deliberately retains the original explicit graph.
      const timeline = addRealtime(txs, [], [], 0);
      if (timeline) {
        const reach = closure([...ids, ...timeline.checkpoints], timeline.links);
        expect(timeline.index.pairs).toBe(all.length);
        expect(new Set([...reach].filter((pair) => !pair.includes("@time-")))).toEqual(closure(ids, all));
      } else expect(all).toHaveLength(0);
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

it("projects a path through multiple checkpoints onto real proof steps and exports the full relation", () => {
  const history = intervalHistory("wave-stale", 60);
  for (let i = 1; i <= 60; i++) history.transactions[i].begin = Math.floor((i - 1) / 20) * 20;
  history.transactions[1].id = "@time-0";
  const result = analyzeHistory(history);
  expect(result.realtime?.pairs).toBe(1200);
  expect(result.realtime?.barriers.map((b) => b.through)).toEqual(["T20", "T40"]);
  expect(result.verdict.anomaly.label).toBe("strict-stale-read");
  const cycle = result.cycles[0].edges;
  expect(cycle).toHaveLength(2);
  expect(cycle.find((e) => e.kind === "rt")).toMatchObject({ from: "@time-0", to: "T60" });
  expect(result.edges).toEqual(expect.arrayContaining(cycle));
  const report = makeAnalysisReport({
    argv: [],
    cwd: ".",
    inputPath: "test.json",
    inputBytes: Buffer.from(JSON.stringify(history)),
    result,
  });
  expect(validateAnalysisReportArtifact(JSON.parse(JSON.stringify(report))).result).toEqual(result);
});

it("matches an all-pairs oracle on seeded irregular intervals, mixed data edges and shuffled input", () => {
  let seed = 12345;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let compressed = 0;
  let failures = 0;
  for (let trial = 0; trial < 80; trial++) {
    const history = intervalHistory("waves", 40);
    const txs = history.transactions.slice(1);
    for (let i = 0; i < 40; i++) {
      const tx = txs[i];
      tx.begin = i < 16 ? 0 : i < 25 ? 16 : 16 + Math.floor(rand() * (i - 14));
      if (rand() < 0.4) {
        const writer = trial % 2 ? Math.floor(rand() * 40) : Math.floor(rand() * i);
        if (writer !== i) tx.ops.push({ type: "read", key: "k" + (writer + 1), value: writer + 1, from: txs[writer].id });
      }
    }
    history.transactions.reverse();
    const strict = analyzeHistory(history);
    const data = analyzeHistory({ ...history, mode: "serializable" }).edges;
    const full = txs.flatMap((a) => txs.filter((b) => a !== b && a.commit! <= b.begin!).map((b) => ({ from: a.id, to: b.id })));
    if (strict.realtime) {
      compressed++;
      const restored = strict.realtime.barriers.flatMap((b) =>
        txs.slice(0, txs.findIndex((t) => t.id === b.through) + 1).flatMap((t) => b.targets.map((id) => t.id + "/" + id)),
      );
      expect(new Set(restored)).toEqual(new Set(full.map((e) => e.from + "/" + e.to)));
      expect(strict.realtime.links).toBeLessThanOrEqual(3 * txs.length);
    }
    const ids = history.transactions.map((t) => t.id);
    const all = [...full, ...data];
    const paths = closure(ids, all);
    expect(strict.ok).toBe(!ids.some((id) => paths.has(id + "/" + id)));
    if (strict.ok) {
      const order = strict.orderWitness!.transactions;
      expect([...order].sort()).toEqual([...ids].sort());
      expect(all.every((e) => order.indexOf(e.from) < order.indexOf(e.to))).toBe(true);
    } else {
      failures++;
      for (const { edges } of strict.cycles) {
        expect(
          edges.every(
            (e, i) => e.to === edges[(i + 1) % edges.length].from && all.some((p) => p.from === e.from && p.to === e.to),
          ),
        ).toBe(true);
      }
    }
  }
  expect(compressed).toBe(80);
  expect(failures).toBeGreaterThan(0);
  expect(failures).toBeLessThan(80);
});
