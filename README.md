# IsoTrace

**Can one serial order explain every read?** IsoTrace follows the dependencies in a transaction history and shows either a valid order or the operations that force a contradiction.

[Try the 12,001-transaction example](https://taz33m.github.io/isotrace/#chain) · [Open the workbench](https://taz33m.github.io/isotrace/) · [Paper](paper/isotrace.pdf) · [Video](https://youtu.be/C0MLM3jucMY)

[![Write skew in the IsoTrace workbench](assets/workbench.png)](https://taz33m.github.io/isotrace/)

## One stale read

T1 changes a gate from 0 to 1. Each transaction passes its output to the next. At the end of the chain, T12000 reads the gate.

- **It reads 1 from T1.** The entire chain fits in serial order.
- **It reads 0 from T0.** The read must come before T1’s write. The other 11,999 dependencies put it after T1. No order works.


Open [One stale read](https://taz33m.github.io/isotrace/#chain) to switch between the two reads, step through the cycle, or filter **All dependencies** by transaction ID, edge ID, key or kind. For your own history, choose **Import JSON**, paste your history and choose **Analyze JSON**. Analysis runs in your browser.

## When the clock changes the verdict

[Compare the same history with and without realtime ordering](https://taz33m.github.io/isotrace/#strict). T1 writes 1. T12000 reads the initial 0. With no intervening data dependencies, a serial order can place the reader first. Strict serializability rules that out because T1 already finished when T12000 began.

[Try two waves of 6,000 transactions](https://taz33m.github.io/isotrace/#barrier). Every transaction in the first group finishes before anyone in the second group starts. One checkpoint enforces **36 million ordering constraints** using 12,000 links. Enter `T12000` to inspect its predecessors, then step through the two transactions that contradict each other.

### How the timeline works

The rule is `commit(A) <= begin(B)`. T0 and aborted transactions are excluded. In commit order, each transaction must follow a prefix of earlier commits. The checker keeps direct edges for sparse graphs. If the direct edge count would exceed three times the number of non-seed transactions, it switches to a chain of shared checkpoints. Each checkpoint inherits the previous prefix, adds new commits and precedes the transactions waiting on that prefix.

This takes O(n log n) time and O(n) space for realtime constraints. The checker projects paths through checkpoints back to timestamped transaction pairs in cycle proofs. Serial orders contain only real transaction IDs.

**Reading JSON reports.** When `result.realtime` is present, `edges` and `kindCounts.rt` include only explicitly emitted edges, including realtime proof steps. Use `realtime.pairs` for the full realtime count. Each entry in `realtime.barriers` means every non-seed committed transaction up to and including `through` in commit order must precede every ID in `targets`. Consumers using an older closed schema need the [updated schema](schemas/report.schema.json).

### Reproduce the benchmarks

Run `npm run bench:strict` after `npm ci`. These are synthetic engine benchmarks. Sizes exclude T0. The CLI defaults to 512 KiB. For trusted files up to 32 MiB, run `npm run analyze -- history.json --large --summary`. Dense graphs can require far more memory than the input file.

| History | Realtime pairs | Stored realtime links |
|---|---:|---:|
| 12,000 sequential | 71,994,000 | 11,999 |
| 12,000 fully concurrent | 0 | 0 |
| 12,000 rolling overlap | 71,910,028 | 35,975 |
| Two groups of 6,000 | 36,000,000 | 12,000 |
| Two groups of 25,000 | 625,000,000 | 50,000 |

[Reference tests](tests/realtime.test.ts) compare checkpoint reachability to all pairs across 720 small schedules and check orders, verdicts and cycle proofs on 80 seeded histories with irregular overlaps and data dependencies.

### One key, 36 million read-write constraints

[Follow a version chain](https://taz33m.github.io/isotrace/#versions). In this synthetic history, 6,000 transactions read gate = 0 and the next 6,000 write new versions. Select **Follow next write** to move from T1 → T6001 to T6001 → T6002. Those two facts put T1 before T6002.

A point read links to the first subsequent writer other than itself. Consecutive writers already have write-write edges on the same key, so following that chain reaches every later writer. The checker indexes versions by key and source transaction. It still checks predicate conflicts against the supplied version order, even when a point edge is implicit.

Reports count stored edges. To recover the remaining point constraints, follow same-key `ww` edges from the target of each `rw` edge. Reachability is preserved. A different cycle can be selected, so witness lengths, IDs and evidence-based anomaly labels may change.

| Readers + writers | Former read-write edges | Stored read-write edges |
|---|---:|---:|
| 800 + 800 | 640,000 | 800 |
| 6,000 + 6,000 | 36,000,000 | 6,000 |
| 25,000 + 25,000 | 625,000,000 | 25,000 |

The former counts are the reader × writer product. At 1,600 transactions, a local Node 24 run of `npm run bench:strict -- hot` dropped from 788 MiB peak process memory at `a96c76f` to 92 MiB. Use `npm run bench:strict -- waves` for the independent-key control. Timings and memory vary by machine.

[Version tests](tests/versions.test.ts) compare graph reachability and verdicts against explicit all-pairs dependencies on 240 seeded histories. They also check self-reads, mixed point and predicate reads, and a strict stale-read failure across two dense groups.

### Many readers, one predicate

[Inspect the shared predicate](https://taz33m.github.io/isotrace/#predicates). Enter `T5999` in the edge filter. This reader saw no active items. So did 5,999 others. Each of 6,000 inserts changes the answer. IsoTrace keeps one proof per inserted row, and every reader remains in the serial order.

Only transactions containing a single predicate read can share evidence. They must have identical begin times, tables, predicates and returned rows. The seed, zero-duration transactions and mixed operations stay separate. Members have the same realtime predecessors, and the earliest finisher carries all the group's outgoing realtime constraints. The checker places the group at its first available position in a passing order.

In JSON, the first ID in each `predicateGroups` array represents the group. Its `prw` edges apply to all members. Expand those edges when enumerating individual conflicts. The [reference tests](tests/cohorts.test.ts) compare 90 cases with the ungrouped checker, including staggered commits and strict failures. Returned row IDs must be unique within each read. Nested object IDs compare independently of property order.

| Synthetic predicate workload | Reader × writer pairs | Stored proofs |
|---|---:|---:|
| 200 identical readers, 200 inserts | 40,000 | 200 |
| 25,000 identical readers, 25,000 inserts | 625,000,000 | 25,000 |
| 200 different thresholds, 200 matching inserts | 40,000 | 40,000 |

**Remaining limit.** Different predicates can match the same rows. IsoTrace retains separate evidence for each distinct predicate, so doubling both groups can still quadruple the output. Run `npm run bench:strict` to reproduce both cases.

## Where the checker broke

Run `npm run bench:depth` after `npm ci`. All three synthetic histories contain 12,001 transactions. The benchmark measures analysis after generation and checks the result, including closure of the full cycle and the conflicting gate read.

| History | Dependencies | Before (`baf736a`) | After |
|---|---:|---|---|
| Current gate | 12,001 | Stack overflow | 12,001 transactions in order |
| Stale gate | 12,002 | Stack overflow | 12,000 edges in one cycle |
| Wide frontier | 1 | 843 ms | 17 ms |

Timings are individual local Node 24 runs. The graph walks now use explicit stacks. Component indexing avoids repeated edge scans, and a priority queue keeps the next eligible transaction in order.

**Scope.** These are sparse histories with explicit read sources and a supplied version order. The checker evaluates the supplied history. It cannot establish a database’s isolation guarantee from one passing trace.

## Quick Start

```bash
npm ci
npm run check
npm run smoke:ui
npm run dev
```

Open `http://127.0.0.1:5173/` to use the local workbench.

## 90-Second Demo Loop

The fastest proof path is the write-skew demo used in the video:

```bash
npm run demo
```

Look for:

- `Result: VIOLATION`
- `Anomaly: Write skew [write-skew]`
- `Implicated transactions: T1, T2`
- `Proof edges: e5 -> e7 (rw -> rw)`
- `Cycle witnesses`

Then launch the workbench:

```bash
npm run dev
```

Select `write_skew_doctors`, inspect the `Isolation Diagnosis` panel, and click an `rw` proof edge. The graph, edge table, selected edge, and transaction operation rows all point back to the same witness.

Supporting demos:

```bash
npm run demo:strict
npm run demo:phantom
npm run demo:predicate2
npm run demo:sql
```

- `npm run demo:strict`: strict stale read using an `rt` plus `rw` cycle.
- `npm run demo:phantom`: explicit predicate phantom-style dependency using `prw` / `prw` proof rows.
- `npm run demo:predicate2`: composite predicates plus modeled deletes.
- `npm run demo:sql`: constrained annotated SQL trace import, not general SQL parsing.

## What It Implements

| Component | What it does | Why it matters |
|---|---|---|
| Explicit history model | Represents transactions, reads, writes, predicate reads, timestamps, and aborted transactions | Keeps the analyzer deterministic and inspectable |
| Runtime + schema validation | Validates JSON histories, examples, and reports | Rejects ambiguous evidence instead of guessing |
| Dependency graph builder | Builds `ww`, `wr`, `rw`, `prw`, and `rt` edges | Turns history facts into proof structure |
| Cycle detector | Finds deterministic cycle witnesses and clean topological order witnesses | Shows why no serial order exists, or why one does |
| Semantic verdicts | Labels supported outcomes: write skew, strict stale read, dependency cycle, valid serial history, aborted-write handling, explicit predicate phantom-style evidence | Makes graph output readable without hiding the proof |
| Predicate proof rows | Stores before/after membership evidence for `prw` edges | Makes phantom-style claims portable and bounded |
| CLI reports | Prints human proof output or JSON report envelopes | Enables reproducible terminal workflows |
| Fixture contracts | Pins expected verdicts, edge kinds, cycle counts, and order witnesses | Prevents regression drift |
| React workbench | Visualizes histories, graph edges, verdicts, proof edges, and custom JSON imports | Makes the hard graph object legible |
| Headless UI smoke | Runs CLI proof checks and browser smoke without the in-app browser | Keeps the demo path automation-friendly |
| Benchmark smoke | Runs generated serial histories at several sizes | Catches gross analyzer regressions without making performance claims |

## Architecture

```mermaid
flowchart LR
    A[Explicit History JSON] --> B[Runtime + Schema Validation]
    B --> C[Dependency Graph Builder]
    C --> D[Cycle / Order Witness]
    D --> E[Semantic Verdict]
    E --> F[CLI Proof]
    E --> G[JSON Report]
    E --> H[React Workbench]
    I[Fixture Manifest] --> J[Artifact Checker]
    G --> J
    H --> K[Headless UI Smoke]
```

Core paths:

- `src/core/analyzer.ts`: graph construction.
- `src/core/graph.ts`: SCC, cycle extraction, topological order.
- `src/core/verdict.ts`: bounded semantic verdicts.
- `src/core/predicate.ts`: explicit predicate evaluation.
- `src/core/report.ts`: JSON report envelopes.
- `src/sql/trace.ts`: constrained annotated SQL trace importer.
- `src/cli.ts`: local analyzer CLI.
- `src/App.tsx`: React workbench over the same analyzer.
- `src/smoke/ui-smoke.ts`: CLI plus headless browser smoke.

## Current Artifact Proof

All results below were produced by local commands in this checkout.

| Proof surface | Verified result |
|---|---|
| Test suite | Graph, analyzer, report and CLI contracts via `npm run check` |
| Fixture contracts | `7` checked by `npm run artifacts:check` |
| Examples | `3` portable examples checked |
| JSON reports | Generated fixture reports and CLI JSON reports validate against schemas |
| Production build | Vite build succeeds inside `npm run check` |
| Benchmark smoke | Generated serial histories run inside `npm run check` |
| UI smoke | CLI proof checks and Playwright browser smoke pass via `npm run smoke:ui` |
| Audit | `npm audit --audit-level=moderate` reports `0` vulnerabilities |

`npm run artifacts:check` validates fixture coverage, fixture verdict contracts, examples, generated fixture reports, CLI JSON reports, fixture catalog output, and the CI workflow file.

## Command Surface

| Command | Purpose |
|---|---|
| `npm ci` | Install locked dependencies |
| `npm run check` | Typecheck, tests, artifact check, production build, benchmark smoke |
| `npm run smoke:ui` | CLI proof checks plus headless workbench smoke |
| `npm run demo` | Write-skew proof over `fixtures/write_skew_doctors.json` |
| `npm run demo:strict` | Strict stale-read proof over `fixtures/stale_read_strict.json` |
| `npm run demo:phantom` | Explicit predicate phantom-style proof over `fixtures/phantom_predicate_cycle.json` |
| `npm run demo:predicate2` | Composite predicate delete proof over `fixtures/composite_predicate_delete_cycle.json` |
| `npm run demo:sql` | Constrained annotated SQL trace import demo |
| `npm run artifacts:check` | Validate fixture contracts, examples, reports, schemas, catalog, CI workflow |
| `npm run fixtures` | Print checked-in fixture catalog |
| `npm run bench` | Run deterministic benchmark smoke |
| `npm run analyze -- <file>` | Analyze a custom history file |
| `npm run analyze -- <file> --summary` | Print verdict and counts without the full transaction order |
| `npm run analyze -- <file> --validate` | Validate a history without running analysis |
| `npm run analyze -- <file> --json` | Emit JSON report envelope |
| `npm run analyze -- <trace.sql> --sql-trace` | Import constrained annotated SQL trace syntax |
| `npm run dev` | Launch the Vite workbench at `127.0.0.1` |
| `npm run build` | Typecheck and build the frontend |

## Fixture Catalog

Fixtures are synthetic, deterministic examples. They are product proof fixtures, not production traces.

| Fixture | Expected verdict | Key evidence |
|---|---|---|
| `aborted_write_ignored.json` | `aborted-write-ignored` | Aborted transaction excluded; clean order witness `T0 -> T2` |
| `composite_predicate_delete_cycle.json` | `predicate-dependency-cycle` | `prw/prw` cycle from composite predicates and modeled deletes |
| `serial_stock_decrement.json` | `valid-serial-history` | Clean order witness `T0 -> T1 -> T2` |
| `stale_read_strict.json` | `strict-stale-read` | `rt/rw` cycle under strict mode |
| `strict_serial_handoff.json` | `valid-serial-history` | Strict clean order witness `T0 -> T1 -> T2` |
| `phantom_predicate_cycle.json` | `predicate-dependency-cycle` | `prw/prw` cycle with before/after predicate row evidence |
| `write_skew_doctors.json` | `write-skew` | `rw/rw` cycle between `T1` and `T2` |

List the full catalog:

```bash
npm run fixtures
```

## Custom Histories

Users can paste or import JSON histories in the workbench. The same runtime validation path is used by the CLI and UI. Unsupported or ambiguous evidence is rejected rather than guessed.

Point reads must name read provenance:

```json
{
  "type": "read",
  "key": "doctor/bob_on_call",
  "value": true,
  "from": "T0"
}
```

Predicate reads are explicit modeled operations:

```json
{
  "type": "predicate-read",
  "table": "doctors",
  "predicate": { "column": "on_call", "op": "=", "value": true },
  "returnedRows": [{ "id": "alice", "on_call": true }]
}
```

Writes can carry relational row evidence for predicate membership checks:

```json
{
  "type": "write",
  "key": "doctors/bob/on_call",
  "value": true,
  "table": "doctors",
  "rowId": "bob",
  "fields": { "on_call": true },
  "mutation": "update"
}
```

See `examples/valid_history.json` and `examples/invalid_history_missing_from.json` for portable examples.

## SQL Trace Import

`--sql-trace` accepts a deliberately small annotated trace syntax:

```sql
BEGIN T1 AT 1 PROCESS worker-a
T1: SELECT id, on_call FROM doctors WHERE id = 'bob' AND on_call = true -> [{"id":"bob","on_call":true,"_from":"T0"}]
T1: UPDATE doctors SET on_call = false WHERE id = 'alice'
COMMIT T1 AT 2
```

Supported statements are `BEGIN`, `COMMIT`, `ROLLBACK`, `INSERT INTO ... VALUES ...`, single-column `UPDATE ... SET ... WHERE id = ...`, and `SELECT cols FROM table WHERE predicate -> JSON rows`. Returned `SELECT` rows must include `_from` provenance and `id` or `_id`.

This importer materializes explicit history evidence. It is not a live database adapter, not a general SQL parser, and not phantom inference from non-returned rows.

## Artifact Paper

PDF: [`paper/isotrace.pdf`](paper/isotrace.pdf)

The paper documents the model, dependency graph construction, verdict layer, predicate-read evidence, fixture table, limitations, and reproducibility commands.

## Claims And Non-Claims

Claims:

- Reconstructs supported dependency edges from explicit histories: `ww`, `wr`, `rw`, `prw`, and `rt`.
- Emits supported semantic verdicts from deterministic graph evidence.
- Validates checked-in fixtures, examples, schemas, report envelopes, and fixture contracts.
- Produces reproducible CLI, JSON, and browser workbench proof surfaces.

Non-claims:

- Not live database certification.
- Not a live DB adapter.
- Not full SQL parsing.
- Not full Elle compatibility.
- Not full Adya anomaly coverage.
- Not general database verification.
- Not a production DB correctness claim.

## Limitations

- Explicit histories only. IsoTrace analyzes supplied evidence; it does not observe real workloads.
- Predicate phantom-style evidence only exists when predicate rows and insert/update/delete row evidence are supplied.
- No inferred missing rows, database snapshots, SQL ranges, joins, expressions, or hidden predicate reads.
- The SQL importer is constrained annotated trace syntax, not database SQL coverage.
- Strict mode requires numeric `begin` and `commit` timestamps on non-initial committed transactions.
- Equal non-initial commit timestamps are rejected because the v1 model needs unambiguous version order.
- Fixtures are synthetic and deterministic.
- Benchmark timings are local smoke measurements, not production performance claims.

## License

IsoTrace uses the [MIT license](LICENSE). The workbench embeds [Canvas UI Grid](https://canvasui.dev/components/grid) by David Haz under its [MIT + Commons Clause terms](public/canvas-ui-license.md).
