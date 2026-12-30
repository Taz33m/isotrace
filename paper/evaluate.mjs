// Run from the repository root with Node 24 after npm ci.
// Only scratch copies of the analyzer are changed. No production flags.
import { spawnSync, execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { cpus, release, totalmem } from "node:os";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

if (process.argv[2] === "child") {
  const [dir, shape, size] = process.argv.slice(3);
  const { analyzeHistory } = await import(pathToFileURL(resolve(dir, "analyzer.ts")));
  const { intervalHistory, hotHistory, predicateHistory } = await import("../src/bench/intervals.ts");
  const n = Number(size);
  const h =
    shape === "hot"
      ? hotHistory(n)
      : ["same", "distinct"].includes(shape)
        ? predicateHistory(n)
        : intervalHistory(shape, n);
  if (shape === "distinct")
    for (const [i, t] of h.transactions.entries()) {
      const op = t.ops[0];
      if (op.type === "predicate-read") op.predicate = { column: "id", op: ">", value: i };
    }
  const t = performance.now();
  const result = analyzeHistory(h);
  const ms = performance.now() - t;
  const mib = process.resourceUsage().maxRSS / 1024;
  assert.equal(result.ok, shape !== "wave-stale");
  if (result.ok) {
    const order = result.orderWitness.transactions;
    const rank = new Map(order.map((id, i) => [id, i]));
    assert.equal(rank.size, n + 1);
    let cursor = 0,
      latest = -1;
    for (const tx of h.transactions.slice(1)) {
      while (cursor < tx.begin) latest = Math.max(latest, rank.get("T" + ++cursor));
      assert.ok(rank.get(tx.id) > latest);
    }
    assert.ok(result.edges.every((e) => rank.get(e.from) < rank.get(e.to)));
  } else {
    const proof = result.cycles[0].edges;
    assert.equal(proof.length, 2);
    assert.ok(proof.some((e) => e.kind === "rw" && e.from === "T" + n && e.to === "T1"));
    assert.ok(proof.some((e) => e.kind === "rt" && e.from === "T1" && e.to === "T" + n));
  }
  console.log(JSON.stringify({ ms, mib, edges: result.edges.length, links: result.realtime?.links ?? 0 }));
} else {
  const scratch = mkdtempSync(resolve("paper", ".study-"));
  try {
    const paths = {};
    const edits = {
      compact: null,
      direct: ["edges, analysisNotes) : undefined", "edges, analysisNotes, Infinity) : undefined"],
      allWrites: ["\n    break;", "\n    continue;"],
      separate: ["const groups = predicateCohorts(normalized.committed);", "const groups = [];"],
    };
    for (const [name, edit] of Object.entries(edits)) {
      const dir = (paths[name] = resolve(scratch, name));
      cpSync("src/core", dir, { recursive: true });
      if (edit) {
        const file = resolve(dir, "analyzer.ts");
        const text = readFileSync(file, "utf8");
        assert.equal(text.split(edit[0]).length, 2, "Analyzer changed. Review ablation " + name);
        writeFileSync(file, text.replace(...edit));
      }
    }
    const rows = [];
    const cases = [
      ["waves", 400, "direct"],
      ["waves", 800, "direct"],
      ["waves", 1600, "direct"],
      ["wave-stale", 800, "direct"],
      ["hot", 400, "allWrites"],
      ["hot", 800, "allWrites"],
      ["hot", 1600, "allWrites"],
      ["same", 400, "separate"],
      ["same", 800, "separate"],
      ["distinct", 800, "separate"],
      ["serial", 12000, "direct"],
      ["waves", 50000],
      ["hot", 50000],
      ["same", 50000],
    ];
    for (let run = 0; run < 7; run++) {
      for (let i = 0; i < cases.length; i++) {
        const [shape, n, other] = cases[(i + run) % cases.length];
        const variants = other ? ["compact", other] : ["compact"];
        if (run % 2) variants.reverse();
        for (const variant of variants) {
          const child = spawnSync(
            process.execPath,
            ["--import", "tsx", process.argv[1], "child", paths[variant], shape, String(n)],
            { encoding: "utf8" },
          );
          assert.equal(child.status, 0, child.stderr);
          rows.push({ shape, n, variant, run, ...JSON.parse(child.stdout) });
        }
      }
      console.error("Finished block", run + 1);
    }
    const git = (...args) => {
      try {
        return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      } catch {
        return null;
      } // A downloaded source archive may lack Git metadata.
    };
    console.log(
      JSON.stringify(
        {
          node: process.version,
          cpu: cpus()[0].model,
          ram: totalmem(),
          os: release(),
          core: git("rev-parse", "HEAD:src/core"),
          bench: git("rev-parse", "HEAD:src/bench"),
          rows,
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
