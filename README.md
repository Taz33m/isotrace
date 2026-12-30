<h1 align="center">
  <img src="assets/mark.svg" width="44" height="44" alt="" align="absmiddle" />
  IsoTrace
</h1>

<p align="center">
  <strong>Can one serial order explain every read?</strong><br />
  Trace a transaction history to a valid order or the cycle that makes one impossible.
</p>

<p align="center">
  <a href="https://taz33m.github.io/isotrace/"><strong>Open the workbench ↗</strong></a>
  &nbsp; · &nbsp; <a href="#run-locally">Quick start</a>
  &nbsp; · &nbsp; <a href="#benchmarks">Benchmarks</a>
  &nbsp; · &nbsp; <a href="paper/isotrace.pdf">Paper</a>
  &nbsp; · &nbsp; <a href="#replication">Replication</a>
</p>

[![IsoTrace showing two opposing read-write dependencies between T1 and T2. Selecting an edge reveals the operations behind it.](assets/workbench.png)](https://taz33m.github.io/isotrace/)

## Two doctors sign off. Nobody is on call.

Alice and Bob each confirm that the other is on call, then sign off. They update different rows. **Which transaction could have gone first?**

| What the transaction saw | What that requires |
| --- | --- |
| Alice saw Bob on call before he signed off | Alice’s transaction must come first · `T1 → T2` |
| Bob saw Alice on call before she signed off | Bob’s transaction must come first · `T2 → T1` |

Neither order works. That cycle is **write skew**. [Select either arrow](https://taz33m.github.io/isotrace/) to inspect the conflicting operations, or read the [input history](fixtures/write_skew_doctors.json).

## Run locally

Use Node.js 24 and npm. The demo runs against the same history shown above.

```sh
git clone https://github.com/Taz33m/isotrace.git
cd isotrace
npm ci
npm run demo
```

The proof identifies both reads and the writes that invalidated them. Look for these lines in the output.

```text
- Anomaly: Write skew [write-skew]
- Implicated transactions: T1, T2
- Proof pattern: rw/rw cycle between committed transactions
- Proof edges: e5 -> e7 (rw -> rw)
```

### Check your own history

**Browser** · Open [IsoTrace](https://taz33m.github.io/isotrace/), choose **Import JSON**, paste a history and select **Analyze JSON**. Analysis runs locally in the browser. To host the workbench yourself, run `npm run dev`.

**Terminal** · Start with [a passing history](examples/valid_history.json). Replace the filename with your own when ready.

```sh
npm run analyze -- examples/valid_history.json --validate
npm run analyze -- examples/valid_history.json --summary
npm run --silent analyze -- examples/valid_history.json --json > report.json
```

<details>
<summary><strong>Input format and ordering rules</strong></summary>

Each point read names the transaction that wrote the version it observed. Here the reader gets the initial value even though the writer already committed.

```json
{
  "name": "stale_gate",
  "description": "The reader sees the original gate value.",
  "transactions": [
    {"id": "T0", "commit": 0, "ops": [{"type": "write", "key": "gate", "value": 0}]},
    {"id": "T1", "begin": 1, "commit": 2, "ops": [{"type": "write", "key": "gate", "value": 1}]},
    {"id": "T2", "begin": 3, "commit": 4, "ops": [{"type": "read", "key": "gate", "value": 0, "from": "T0"}]}
  ]
}
```

**Serializable** permits `T0 → T2 → T1`. **Strict** also respects elapsed time. T1 finished before T2 began, so the required order reverses and a cycle closes.

- `T0` is the optional initial state. Aborted transactions are excluded from the committed graph.
- Supply unique commit times for all committed non-seed transactions or omit them all to use input order. Strict mode requires numeric begin and commit times. A commit at the next transaction’s start counts as preceding it.
- Predicate reads need a predicate and returned rows with unique IDs. Supply row evidence for writes that can change membership. See the [update](fixtures/phantom_predicate_cycle.json) and [composite delete](fixtures/composite_predicate_delete_cycle.json) examples.

[History schema](schemas/history.schema.json) · [Invalid input example](examples/invalid_history_missing_from.json) · [Validation code](src/core/validate.ts)

</details>

<details>
<summary><strong>CLI options, CI exit codes and annotated SQL</strong></summary>

Use `npm run analyze -- <file> [options]`.

| Option | Behavior |
| --- | --- |
| `--strict` | Require the order to respect transaction timestamps |
| `--validate` | Check the input without analyzing the graph |
| `--summary` | Print the verdict and counts. Use separately from `--validate` and `--json` |
| `--json` | Emit a [structured report](schemas/report.schema.json) including the full input |
| `--fail-on-violation` | Exit 2 after printing a violation. Input errors exit 1 |
| `--large` | Raise the input limit from 512 KiB to 32 MiB for trusted files. Dense graphs can use much more memory |
| `--sql-trace` | Import an [annotated SQL trace](examples/write_skew_sql_trace.sql) |

The [SQL importer](src/sql/trace.ts) accepts a constrained set of transaction statements, inserts, single-column updates by ID and selects with explicit JSON results. Returned rows need `_from` and `id` or `_id`. Run `npm run demo:sql` for a complete example or `npm run fixtures` for the fixture catalog.

</details>

## Benchmarks

Each link opens a synthetic history you can change or inspect. Counts exclude the initial seed. The last column measures the mechanism named in each row, not the total size of the graph.

| Interactive example | Constraints | Stored representation |
| --- | ---: | ---: |
| [12,000 sequential transactions](https://taz33m.github.io/isotrace/#strict) | 71,994,000 realtime pairs | 11,999 direct edges |
| [Two waves of 6,000](https://taz33m.github.io/isotrace/#barrier) | 36,000,000 realtime pairs | 12,000 checkpoint links |
| [6,000 readers and 6,000 writers on one key](https://taz33m.github.io/isotrace/#versions) | 36,000,000 read-write pairs | 6,000 read-write edges |
| [6,000 identical queries and 6,000 inserts](https://taz33m.github.io/isotrace/#predicates) | 36,000,000 predicate conflicts | 6,000 row proofs |

**Where it still gets expensive** · Different predicates can match the same rows. With 200 distinct thresholds and 200 matching inserts, IsoTrace retains all 40,000 proofs. Double both groups and the output quadruples.

<details>
<summary><strong>How to read a compact proof</strong></summary>

| Edge | Meaning |
| --- | --- |
| `ww` | One write precedes the next version of the same key |
| `wr` | A writer supplied the version a reader observed |
| `rw` | A reader must precede a later writer of the key |
| `prw` | A write changes membership in a predicate result |
| `rt` | A transaction finished before or exactly when another began |

**[Realtime](src/core/realtime.ts)** · A transaction must follow every earlier commit through its start time. Sparse histories retain direct edges. Dense ones share checkpoints. In JSON, the `through` field of each `realtime.barriers` entry identifies the last non-seed commit that every transaction in `targets` must follow. Use `realtime.pairs` for the full count.

**[Versions](src/core/analyzer.ts)** · A read links to the first subsequent writer other than itself. Follow same-key `ww` edges to find later writers. The workbench’s **Follow next write** button walks this chain.

**[Predicates](src/core/cohorts.ts)** · Pure readers with identical start times, predicates and returned rows on the same table can share evidence. The first ID in each `predicateGroups` entry represents the group. Its `prw` edges apply to all members. Search for `T5999` in the [shared predicate example](https://taz33m.github.io/isotrace/#predicates) to see this mapping.

Reports count stored edges. The [graph engine](src/core/graph.ts) selects a deterministic witness for each cyclic component. Equivalent representations can produce different paths, edge IDs and evidence-based labels.

</details>

<details>
<summary><strong>Reproduce the measurements and correctness checks</strong></summary>

```sh
npm run check
npm run smoke:ui
npm run bench:strict -- waves
npm run bench:strict -- hot
```

`npm run check` runs typechecking, tests, fixture and schema validation, the production build and all three benchmark suites. The last two commands measure peak process memory in separate runs with 1,600 transactions each. Local timings and memory vary by machine.

The [depth benchmark](src/bench/depth.ts) checks a 12,000-edge cycle. The [strict benchmark](src/bench/strict.ts) reaches 50,000 transactions. Independent checks cover [720 small schedules and 80 irregular histories](tests/realtime.test.ts), [240 mixed-version cases](tests/versions.test.ts) and [90 grouped-reader controls](tests/cohorts.test.ts).

[Latest CI runs](https://github.com/Taz33m/isotrace/actions/workflows/ci.yml) · [Fixture contracts](src/fixtures/manifest.ts) · [Browser checks](src/smoke/ui-smoke.ts)

</details>

## Systems report

[**IsoTrace — Compact witnesses for transaction histories with fixed version order**](paper/isotrace.pdf)

When 800 transactions finish before another 800 start, a graph can express the timing constraint with **640,000 edges** or **one checkpoint and 1,600 links**. On this synthetic workload, the checkpoint reduced median analysis time from 238.5 ms to 10.6 ms. The paper explains why the reduction works and shows where similar savings disappear for distinct predicates.

[LaTeX source](paper/isotrace.tex) · [Raw measurements](paper/measurements.json) · [Original paper](paper/original/isotrace.pdf)

### Replication

[**Download the replication package (ZIP)**](https://github.com/Taz33m/isotrace/raw/refs/heads/main/paper/IsoTrace-study.zip) or use a checkout of this repository. The package includes the analyzer, fixtures, package lockfile, experiment scripts and both papers.

From the extracted project root with Node.js 24, run the independent checker and summarize the archived measurements.

```sh
npm ci
node --import tsx paper/oracle.mjs
node paper/summarize.mjs
```

The checker enumerates serial orders for 2,400 synthetic histories in two modes. All 4,800 decisions agreed. A separate example demonstrates the local read limitation below.

To repeat the timing study, run all 25 configurations in seven blocks, each measurement in a fresh process. The largest control can use over 700 MiB.

```sh
node paper/evaluate.mjs > fresh.json
node paper/summarize.mjs fresh.json
```

Build the PDF with `tectonic -o paper paper/isotrace.tex` using Tectonic 0.17.0.

## Scope

IsoTrace checks the observations you supply. A passing history establishes that the modeled constraints admit a serial order. It cannot certify a database’s isolation guarantees or reconstruct unobserved rows, ranges or snapshots. The checker can also miss local errors. For example, a transaction that reads the seed value after its own write can pass the inter-transaction checks.

IsoTrace is [MIT licensed](LICENSE). The workbench includes [Canvas UI Grid](https://canvasui.dev/components/grid) under its [MIT + Commons Clause terms](public/canvas-ui-license.md).
