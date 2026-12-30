import { expandReaderOrder, predicateCohorts } from "./cohorts";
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
  const groups = predicateCohorts(normalized.committed);
  const shared = new Set(groups.flatMap(group => group.slice(1)));
  const edges = buildEdges(normalized.committed, versions, analysisNotes, shared);
  if (groups.length) analysisNotes.push(`${shared.size} predicate readers reuse the first reader’s proof in each predicateGroups entry. Counts include stored edges only.`);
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
  if (orderWitness && groups.length) {
    orderWitness.transactions = expandReaderOrder(orderWitness.transactions, groups);
    orderWitness.summary += " Includes every reader sharing predicate evidence.";
  }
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
    ...(groups.length ? {predicateGroups:groups} : {}),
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

function buildEdges(transactions: Transaction[], versions: Map<string, VersionWrite[]>, analysisNotes: string[], shared: Set<string>): DependencyEdge[] {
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

  const ranks = new Map<string, Map<string, number>>();
  for (const [key, writers] of versions) {
    if (writers.length > 1) ranks.set(key, new Map(writers.map((w, i) => [w.tx.id, i])));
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

  let reduced = false;
  for (const tx of transactions) {
    for (const op of tx.ops) {
      if (op.type !== "read") continue;
      const source = ranks.get(op.key)?.get(op.from) ?? 0;
      const writers = versions.get(op.key)!;
      if (writers.length > source + 2) reduced = true;
      addReadDependencies(tx, op, writers, source, add);
    }
  }
  if (reduced) addNote("Point reads link to the next distinct writer. Follow write-write edges on the same key for later versions. Counts include explicit edges only.");
  addPredicateReadDependencies(transactions, ranks, add, addNote, shared);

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
  keyVersions: VersionWrite[],
  readFromIndex: number,
  add: (edge: Omit<DependencyEdge, "id">) => void,
): void {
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

  // Adjacent ww edges carry this ordering to every later writer.
  // Skip the reader's own write, which cannot be a dependency on itself.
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
    break;
  }
}

function addPredicateReadDependencies(
  transactions: Transaction[],
  ranks: Map<string, Map<string, number>>,
  add: (edge: Omit<DependencyEdge, "id">) => void,
  addNote: (note: string) => void,
  shared: Set<string>,
): void {
  type Candidate = { writer: Transaction; write: WriteOp & { table: string; rowId: JsonValue } };
  const tables = new Map<string, Candidate[]>();
  for (const writer of transactions) {
    for (const write of writer.ops) {
      if (write.type !== "write" || !isRelationalWrite(write)) continue;
      const list = tables.get(write.table) ?? [];
      list.push({ writer, write });
      tables.set(write.table, list);
    }
  }
  for (const reader of transactions) {
    if (shared.has(reader.id)) continue;
    for (const op of reader.ops) {
      if (op.type !== "predicate-read") continue;
      const rows = new Map(op.returnedRows.map(row => [predicateRowIdentity(row.id), row]));
      for (const {writer,write} of tables.get(op.table) ?? []) {
        if (writer.id === reader.id || !couldAffectPredicateRead(reader, writer)) continue;
        const returned = rows.get(predicateRowIdentity(write.rowId));
        const beforeMatches = returned !== undefined;
        const afterMatches = afterPredicateMembership(write, op, addNote);
        if (afterMatches === "unknown") continue;
        if (beforeMatches === afterMatches) continue;
        if (hasEquivalentPointRw(ranks, reader, writer, write)) continue;
        const rowKey = relationalRowKey(write.table, write.rowId);
        const mutation = edgeMutation(write, beforeMatches, afterMatches);
        const predicateProof = buildPredicateProof(write, op, beforeMatches, afterMatches, mutation, returned);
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

function couldAffectPredicateRead(reader: Transaction, writer: Transaction): boolean {
  if (typeof reader.begin !== "number" || typeof writer.commit !== "number") return true;
  return writer.commit > reader.begin;
}

// A point dependency may be implicit through a chain of later versions.
function hasEquivalentPointRw(
  ranks: Map<string, Map<string, number>>, reader: Transaction, writer: Transaction, write: WriteOp,
): boolean {
  const prefix = relationalRowKey(write.table ?? "", write.rowId ?? null) + "/";
  return reader.ops.some(op => {
    if (op.type !== "read" || !op.key.startsWith(prefix)) return false;
    const index = ranks.get(op.key);
    const target = index?.get(writer.id);
    const source = index?.get(op.from);
    return target !== undefined && source !== undefined && target > source;
  });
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
  returned?: PredicateReadRow,
): PredicateProof {
  return {
    table: write.table,
    rowId: write.rowId,
    predicate: read.predicate,
    mutation,
    before: beforeProofEvidence(write, read, beforeMatches, returned),
    after: afterProofEvidence(write, afterMatches),
    explanation: `${mutation} changed ${write.table}/${formatJsonValue(write.rowId)} from ${beforeMatches ? "matching" : "not matching"} to ${afterMatches ? "matching" : "not matching"} for ${formatPredicate(read.predicate)}.`,
  };
}

function beforeProofEvidence(
  write: WriteOp & { rowId: JsonValue },
  read: PredicateReadOp,
  beforeMatches: boolean,
  returnedRow?: PredicateReadRow,
): PredicateProofRowEvidence {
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
