import { addRealtime, projectCycle, type Timeline } from "./realtime";
import type {
  AnalysisResult,
  CycleWitness,
  DependencyEdge,
  EdgeKind,
  GraphNode,
  History,
  IsolationMode,
  JsonValue,
  OrderWitness,
  PredicateProof,
  PredicateProofRowEvidence,
  PredicateReadOp,
  PredicateReadRow,
  ReadOp,
  Transaction,
  WriteMutation,
  WriteOp,
} from "./types";
import { formatJsonValue } from "./format";
import { evaluatePredicateTruth, formatPredicate, predicateRowIdentity, type PredicateTruth } from "./predicate";
import { edgeSignature, findCycleInComponent, tarjanScc, topologicalOrder } from "./graph";
import { HistoryValidationError, normalizeHistory } from "./validate";
import { buildIsolationVerdict } from "./verdict";

export interface AnalyzeOptions {
  strict?: boolean;
}

interface VersionWrite {
  tx: Transaction;
  op: WriteOp;
  order: number;
}

const EDGE_KIND_LABEL: Record<EdgeKind, string> = {
  ww: "write-write",
  wr: "write-read",
  rw: "read-write anti-dependency",
  prw: "predicate-read/write anti-dependency",
  rt: "realtime",
};

export function analyzeHistory(history: History, options: AnalyzeOptions = {}): AnalysisResult {
  const normalized = normalizeHistory(history);
  const mode: IsolationMode = options.strict || history.mode === "strict-serializable" ? "strict-serializable" : "serializable";
  if (mode === "strict-serializable") {
    requireStrictTimestamps(normalized.committed);
  }
  const nodes = buildNodes(normalized.committed);
  const versions = buildVersionIndex(normalized.committed, normalized.order);
  const analysisNotes: string[] = [];
  const edges = buildEdges(normalized.committed, versions, analysisNotes);
  const ids = nodes.map((node) => node.id);
  const dataCount = edges.length;
  const serialCycles = findCycles(ids, edges);
  const timeline = mode === "strict-serializable" ? addRealtime(normalized.committed, edges, analysisNotes) : undefined;
  const graphIds = timeline ? ids.concat([...timeline.checkpoints]) : ids;
  const graphEdges = timeline ? edges.concat(timeline.links) : edges;
  const cycles = graphEdges.length === dataCount
    ? serialCycles
    : findCycles(graphIds, graphEdges, timeline ? (path) => projectCycle(path, timeline, normalized.txById, edges) : undefined);
  edges.sort(compareEdges);
  const orderWitness = buildOrderWitness(mode, graphIds, graphEdges, cycles, timeline);
  const kindCounts = countKinds(edges);
  const ignoredTransactions = normalized.ignored.map((tx) => tx.id);
  const verdict = buildIsolationVerdict({
    mode,
    cycles,
    serialCycles,
    ignoredTransactions,
  });

  return {
    history,
    ...(timeline && { realtime: timeline.index }),
    mode,
    ok: cycles.length === 0,
    verdict,
    nodes,
    edges,
    cycles,
    orderWitness,
    ignoredTransactions,
    kindCounts,
    validationNotes: normalized.notes.concat(analysisNotes),
  };
}

export function modeForHistory(history: History, options: AnalyzeOptions = {}): IsolationMode {
  return options.strict || history.mode === "strict-serializable" ? "strict-serializable" : "serializable";
}

export function edgeKindLabel(kind: EdgeKind): string {
  return EDGE_KIND_LABEL[kind];
}

function buildNodes(transactions: Transaction[]): GraphNode[] {
  return transactions.map((tx) => ({
    id: tx.id,
    label: tx.label ?? tx.id,
    process: tx.process,
    begin: tx.begin,
    commit: tx.commit,
    opCount: tx.ops.length,
  }));
}

function buildOrderWitness(mode: IsolationMode, ids: string[], edges: DependencyEdge[], cycles: CycleWitness[], timeline?: Timeline): OrderWitness | null {
  if (cycles.length > 0) return null;
  const order = topologicalOrder(ids, edges);
  if (!order) return null;
  const transactions = timeline ? order.filter(id => !timeline.checkpoints.has(id)) : order;
  const visible = timeline ? edges.filter(edge => edge.kind !== "rt") : edges;
  return {
    kind: "topological-order",
    mode,
    transactions,
    edgeIds: visible.map((edge) => edge.id),
    summary: timeline ? `The order satisfies ${visible.length} data dependencies and ${timeline.index.pairs} realtime pairs.` : `A deterministic topological order satisfies all ${edges.length} dependency edges under ${mode}.`,
  };
}

function buildVersionIndex(transactions: Transaction[], order: Map<string, number>): Map<string, VersionWrite[]> {
  const versions = new Map<string, VersionWrite[]>();
  for (const tx of transactions) {
    for (const op of tx.ops) {
      if (op.type !== "write") continue;
      const bucket = versions.get(op.key) ?? [];
      bucket.push({ tx, op, order: order.get(tx.id) ?? 0 });
      versions.set(op.key, bucket);
    }
  }
  for (const bucket of versions.values()) {
    bucket.sort((a, b) => a.order - b.order || a.tx.id.localeCompare(b.tx.id));
  }
  return versions;
}

function buildEdges(transactions: Transaction[], versions: Map<string, VersionWrite[]>, analysisNotes: string[]): DependencyEdge[] {
  const seen = new Set<string>();
  const edges: DependencyEdge[] = [];
  const seenNotes = new Set<string>();

  function add(edge: Omit<DependencyEdge, "id">): void {
    if (edge.from === edge.to && edge.kind !== "rt") return;
    const signature = edgeSignature(edge);
    if (seen.has(signature)) return;
    seen.add(signature);
    edges.push({ ...edge, id: `e${edges.length + 1}` });
  }

  function addNote(note: string): void {
    if (seenNotes.has(note)) return;
    seenNotes.add(note);
    analysisNotes.push(note);
  }

  for (const [key, writers] of versions) {
    for (let index = 1; index < writers.length; index += 1) {
      const previous = writers[index - 1];
      const next = writers[index];
      add({
        from: previous.tx.id,
        to: next.tx.id,
        kind: "ww",
        key,
        value: next.op.value,
        reason: `${previous.tx.id}'s version of ${key} precedes ${next.tx.id}'s write of ${formatJsonValue(next.op.value)}.`,
      });
    }
  }

  for (const tx of transactions) {
    for (const op of tx.ops) {
      if (op.type !== "read") continue;
      addReadDependencies(tx, op, versions, add);
    }
  }
  addPredicateReadDependencies(transactions, edges, add, addNote);

  return edges;
}

function requireStrictTimestamps(transactions: Transaction[]): void {
  for (const tx of transactions) {
    if (tx.id === "T0") continue;
    if (typeof tx.begin !== "number" || typeof tx.commit !== "number") {
      throw new HistoryValidationError(`${tx.id} requires numeric begin and commit timestamps for strict-serializable analysis`);
    }
  }
}

function addReadDependencies(
  reader: Transaction,
  op: ReadOp,
  versions: Map<string, VersionWrite[]>,
  add: (edge: Omit<DependencyEdge, "id">) => void,
): void {
  const keyVersions = versions.get(op.key) ?? [];
  const readFromIndex = keyVersions.findIndex((version) => version.tx.id === op.from);

  if (op.from !== reader.id) {
    add({
      from: op.from,
      to: reader.id,
      kind: "wr",
      key: op.key,
      value: op.value,
      reason: `${reader.id} read ${op.key}=${formatJsonValue(op.value)} from ${op.from}.`,
    });
  }

  if (readFromIndex < 0) return;
  for (let index = readFromIndex + 1; index < keyVersions.length; index += 1) {
    const later = keyVersions[index];
    if (later.tx.id === reader.id) continue;
    add({
      from: reader.id,
      to: later.tx.id,
      kind: "rw",
      key: op.key,
      value: later.op.value,
      reason: `${reader.id} read ${op.key} from ${op.from}. That version precedes ${later.tx.id}’s write of ${formatJsonValue(later.op.value)}, so ${reader.id} must come first in any serial order.`,
    });
  }
}

function addPredicateReadDependencies(
  transactions: Transaction[],
  currentEdges: DependencyEdge[],
  add: (edge: Omit<DependencyEdge, "id">) => void,
  addNote: (note: string) => void,
): void {
  for (const reader of transactions) {
    for (const op of reader.ops) {
      if (op.type !== "predicate-read") continue;
      for (const writer of transactions) {
        if (writer.id === reader.id) continue;
        if (!couldAffectPredicateRead(reader, writer)) continue;
        for (const write of writer.ops) {
          if (write.type !== "write" || !isRelationalWrite(write) || write.table !== op.table) continue;
          const beforeMatches = returnedRowsContain(op, write.rowId);
          const afterMatches = afterPredicateMembership(write, op, addNote);
          if (afterMatches === "unknown") continue;
          if (beforeMatches === afterMatches) continue;
          if (hasEquivalentPointRw(currentEdges, reader.id, writer.id, write)) continue;
          const rowKey = relationalRowKey(write.table, write.rowId);
          const mutation = edgeMutation(write, beforeMatches, afterMatches);
          const predicateProof = buildPredicateProof(write, op, beforeMatches, afterMatches, mutation);
          add({
            from: reader.id,
            to: writer.id,
            kind: "prw",
            key: rowKey,
            table: write.table,
            rowId: write.rowId,
            predicate: op.predicate,
            predicateChange: { beforeMatches, afterMatches, mutation },
            predicateProof,
            mutation,
            reason: `${reader.id} predicate-read ${write.table} where ${formatPredicate(op.predicate)} ${beforeMatches ? "returned" : "did not return"} row ${formatJsonValue(write.rowId)}, before ${writer.id}'s ${mutation} changed membership to ${afterMatches ? "matching" : "not matching"}.`,
          });
        }
      }
    }
  }
}

function couldAffectPredicateRead(reader: Transaction, writer: Transaction): boolean {
  if (typeof reader.begin !== "number" || typeof writer.commit !== "number") return true;
  return writer.commit > reader.begin;
}

function returnedRowsContain(op: PredicateReadOp, rowId: WriteOp["rowId"]): boolean {
  return returnedRowFor(op, rowId) !== null;
}

function returnedRowFor(op: PredicateReadOp, rowId: WriteOp["rowId"]): PredicateReadRow | null {
  return op.returnedRows.find((row) => predicateRowIdentity(row.id) === predicateRowIdentity(rowId ?? null)) ?? null;
}

function hasEquivalentPointRw(edges: DependencyEdge[], readerId: string, writerId: string, write: WriteOp): boolean {
  const rowKey = relationalRowKey(write.table ?? "", write.rowId ?? null);
  return edges.some((edge) => edge.kind === "rw" && edge.from === readerId && edge.to === writerId && edge.key?.startsWith(`${rowKey}/`));
}

function isRelationalWrite(op: WriteOp): op is WriteOp & { table: string; rowId: JsonValue } {
  return typeof op.table === "string" && "rowId" in op && op.rowId !== undefined;
}

function relationalRowKey(table: string, rowId: WriteOp["rowId"]): string {
  return `${table}/${String(rowId ?? "null")}`;
}

function afterPredicateMembership(
  write: WriteOp & { table: string; rowId: JsonValue },
  read: PredicateReadOp,
  addNote: (note: string) => void,
): Exclude<PredicateTruth, "unknown"> | "unknown" {
  if (write.mutation === "delete") return false;
  const rowAfter = rowAfterEvidence(write);
  if (!rowAfter) {
    addNote(`${write.key} has no rowAfter or fields evidence; predicate-read ${read.table} where ${formatPredicate(read.predicate)} was not evaluated for ${write.table}/${formatJsonValue(write.rowId)}.`);
    return "unknown";
  }
  const result = evaluatePredicateTruth(rowAfter, read.predicate);
  if (result === "unknown") {
    addNote(`${write.key} row evidence is missing columns for predicate ${formatPredicate(read.predicate)}; no prw edge inferred for ${write.table}/${formatJsonValue(write.rowId)}.`);
  }
  return result;
}

function rowAfterEvidence(write: WriteOp & { rowId: JsonValue }): Record<string, JsonValue> | null {
  if (write.rowAfter && typeof write.rowAfter === "object" && !Array.isArray(write.rowAfter)) {
    return { ...write.rowAfter, id: write.rowId };
  }
  if (write.fields && typeof write.fields === "object" && !Array.isArray(write.fields)) {
    return { ...write.fields, id: write.rowId };
  }
  return null;
}

function rowBeforeEvidence(write: WriteOp & { rowId: JsonValue }): Record<string, JsonValue> | null {
  if (write.rowBefore && typeof write.rowBefore === "object" && !Array.isArray(write.rowBefore)) {
    return { ...write.rowBefore, id: write.rowId };
  }
  return null;
}

function buildPredicateProof(
  write: WriteOp & { table: string; rowId: JsonValue },
  read: PredicateReadOp,
  beforeMatches: boolean,
  afterMatches: boolean,
  mutation: WriteMutation,
): PredicateProof {
  return {
    table: write.table,
    rowId: write.rowId,
    predicate: read.predicate,
    mutation,
    before: beforeProofEvidence(write, read, beforeMatches),
    after: afterProofEvidence(write, afterMatches),
    explanation: `${mutation} changed ${write.table}/${formatJsonValue(write.rowId)} from ${beforeMatches ? "matching" : "not matching"} to ${afterMatches ? "matching" : "not matching"} for ${formatPredicate(read.predicate)}.`,
  };
}

function beforeProofEvidence(
  write: WriteOp & { rowId: JsonValue },
  read: PredicateReadOp,
  beforeMatches: boolean,
): PredicateProofRowEvidence {
  const returnedRow = returnedRowFor(read, write.rowId);
  if (returnedRow) {
    return { matches: beforeMatches, row: { ...returnedRow }, source: "returnedRows" };
  }
  const rowBefore = rowBeforeEvidence(write);
  if (rowBefore) {
    const beforeTruth = evaluatePredicateTruth(rowBefore, read.predicate);
    if (beforeTruth !== "unknown" && beforeTruth === beforeMatches) {
      return { matches: beforeMatches, row: rowBefore, source: "rowBefore" };
    }
  }
  return { matches: beforeMatches, row: null, source: "none" };
}

function afterProofEvidence(write: WriteOp & { rowId: JsonValue }, afterMatches: boolean): PredicateProofRowEvidence {
  if (write.mutation === "delete") {
    return { matches: afterMatches, row: null, source: "delete" };
  }
  if (write.rowAfter && typeof write.rowAfter === "object" && !Array.isArray(write.rowAfter)) {
    return { matches: afterMatches, row: { ...write.rowAfter, id: write.rowId }, source: "rowAfter" };
  }
  if (write.fields && typeof write.fields === "object" && !Array.isArray(write.fields)) {
    return { matches: afterMatches, row: { ...write.fields, id: write.rowId }, source: "fields" };
  }
  return { matches: afterMatches, row: null, source: "none" };
}

function edgeMutation(
  write: WriteOp,
  beforeMatches: boolean,
  afterMatches: boolean,
): WriteMutation {
  if (write.mutation) return write.mutation;
  if (!beforeMatches && afterMatches) return "insert";
  return "update";
}

function findCycles(nodeIds: string[], edges: DependencyEdge[], project?: (path: DependencyEdge[]) => DependencyEdge[]): CycleWitness[] {
  const components = tarjanScc({ nodes: nodeIds, edges });
  const cycles: CycleWitness[] = [];

  const owner = new Map<string, string[]>();
  const internal = new Map<string[], DependencyEdge[]>();
  for (const component of components) {
    for (const node of component) owner.set(node, component);
  }
  for (const edge of edges) {
    const component = owner.get(edge.from);
    if (!component || component !== owner.get(edge.to)) continue;
    const bucket = internal.get(component) ?? [];
    bucket.push(edge);
    internal.set(component, bucket);
  }
  for (const component of components) {
    const candidates = internal.get(component);
    if (!candidates) continue;
    const path = findCycleInComponent(component, candidates);
    if (!path) continue;
    const cycleEdges = project ? project(path) : path;
    const classification = classifyCycle(cycleEdges);
    const txs = cycleTransactions(cycleEdges);
    cycles.push({
      id: `cycle-${cycles.length + 1}`,
      classification,
      transactions: txs,
      edges: cycleEdges,
      summary: summarizeCycle(classification, cycleEdges, txs),
    });
  }

  return cycles.sort((a, b) => a.id.localeCompare(b.id));
}

function classifyCycle(edges: DependencyEdge[]): CycleWitness["classification"] {
  if (edges.some((edge) => edge.kind === "rt")) return "strict-serializability";
  if (edges.some((edge) => edge.kind === "rw" || edge.kind === "prw")) return "serializability";
  return "dependency-cycle";
}

function summarizeCycle(classification: CycleWitness["classification"], edges: DependencyEdge[], transactions: string[]): string {
  const kinds = Array.from(new Set(edges.map((edge) => edge.kind))).join(", ");
  if (classification === "strict-serializability") {
    return `Strict serializability is violated: ${transactions.join(" -> ")} closes a cycle containing realtime order and ${kinds} dependencies.`;
  }
  if (classification === "serializability") {
    return `Serializable order is impossible: ${transactions.join(" -> ")} closes a dependency cycle containing ${kinds}.`;
  }
  return `The dependency graph contains a cycle: ${transactions.join(" -> ")} using ${kinds} dependencies.`;
}

function cycleTransactions(edges: DependencyEdge[]): string[] {
  if (edges.length === 0) return [];
  const txs = edges.map((edge) => edge.from);
  txs.push(edges[edges.length - 1].to);
  return txs;
}

function countKinds(edges: DependencyEdge[]): Record<EdgeKind, number> {
  return edges.reduce<Record<EdgeKind, number>>(
    (counts, edge) => {
      counts[edge.kind] += 1;
      return counts;
    },
    { ww: 0, wr: 0, rw: 0, prw: 0, rt: 0 },
  );
}

function compareEdges(a: DependencyEdge, b: DependencyEdge): number {
  return a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.kind.localeCompare(b.kind) || (a.key ?? "").localeCompare(b.key ?? "");
}
