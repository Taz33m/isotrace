export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type IsolationMode = "serializable" | "strict-serializable";

export type TransactionStatus = "committed" | "aborted";

export type PredicateOperator = "=" | "!=" | "<" | "<=" | ">" | ">=";

export type PredicateExpression = PredicateLeaf | PredicateAll | PredicateAny | PredicateNot;

export interface PredicateLeaf {
  column: string;
  op: PredicateOperator;
  value: JsonValue;
}

export interface PredicateAll {
  all: PredicateExpression[];
}

export interface PredicateAny {
  any: PredicateExpression[];
}

export interface PredicateNot {
  not: PredicateExpression;
}

export type PredicateReadRow = { id: JsonValue } & Record<string, JsonValue>;

export type WriteMutation = "insert" | "update" | "delete";

export interface ReadOp {
  type: "read";
  key: string;
  value: JsonValue;
  from: string;
  predicate?: PredicateReadEvidence;
}

export interface WriteOp {
  type: "write";
  key: string;
  value: JsonValue;
  table?: string;
  rowId?: JsonValue;
  fields?: Record<string, JsonValue>;
  mutation?: WriteMutation;
  rowBefore?: Record<string, JsonValue> | null;
  rowAfter?: Record<string, JsonValue> | null;
}

export interface PredicateReadEvidence {
  table: string;
  where: string;
  rowId: JsonValue;
  sourceSql: string;
}

export interface PredicateReadOp {
  type: "predicate-read";
  table: string;
  predicate: PredicateExpression;
  returnedRows: PredicateReadRow[];
  sourceSql?: string;
  note?: string;
}

export type TxOp = ReadOp | WriteOp | PredicateReadOp;

export interface Transaction {
  id: string;
  label?: string;
  process?: string;
  begin?: number;
  commit?: number;
  status?: TransactionStatus;
  ops: TxOp[];
}

export interface History {
  name: string;
  description: string;
  mode?: IsolationMode;
  transactions: Transaction[];
}

export type EdgeKind = "ww" | "wr" | "rw" | "prw" | "rt";

export interface PredicateMembershipChange {
  beforeMatches: boolean;
  afterMatches: boolean;
  mutation?: WriteMutation;
}

export type PredicateProofSource = "returnedRows" | "rowBefore" | "fields" | "rowAfter" | "delete" | "none";

export interface PredicateProofRowEvidence {
  matches: boolean;
  row: Record<string, JsonValue> | null;
  source: PredicateProofSource;
}

export interface PredicateProof {
  table: string;
  rowId: JsonValue;
  predicate: PredicateExpression;
  mutation: WriteMutation;
  before: PredicateProofRowEvidence;
  after: PredicateProofRowEvidence;
  explanation: string;
}

export interface DependencyEdge {
  id: string;
  from: string;
  to: string;
  kind: EdgeKind;
  key?: string;
  value?: JsonValue;
  table?: string;
  rowId?: JsonValue;
  predicate?: PredicateExpression;
  predicateChange?: PredicateMembershipChange;
  predicateProof?: PredicateProof;
  mutation?: WriteMutation;
  reason: string;
}

export interface GraphNode {
  id: string;
  label: string;
  process?: string;
  begin?: number;
  commit?: number;
  opCount: number;
}

export interface CycleWitness {
  id: string;
  classification: "serializability" | "strict-serializability" | "dependency-cycle";
  summary: string;
  edges: DependencyEdge[];
  transactions: string[];
}

export interface OrderWitness {
  kind: "topological-order";
  mode: IsolationMode;
  transactions: string[];
  edgeIds: string[];
  summary: string;
}

export type IsolationCheckStatus = "pass" | "fail" | "not-evaluated";

export type AnomalyClass =
  | "write-skew"
  | "predicate-dependency-cycle"
  | "strict-stale-read"
  | "dependency-cycle"
  | "valid-serial-history"
  | "aborted-write-ignored";

export interface IsolationCheckVerdict {
  status: IsolationCheckStatus;
  reason: string;
}

export interface IsolationVerdictEvidence {
  kind: "cycle" | "edge-pattern" | "validation-note" | "none";
  cycleId?: string;
  edgeIds: string[];
  edgeKinds: EdgeKind[];
  proofEdges: ProofEdgeFact[];
  pattern: string;
}

export interface ProofEdgeFact {
  edgeId: string;
  edgeKind: EdgeKind;
  sourceTransaction: string;
  targetTransaction: string;
  sourceFact: string;
  targetFact: string;
  predicateProof?: PredicateProof;
  summary: string;
}

export interface IsolationVerdict {
  serializable: IsolationCheckVerdict;
  strictSerializable: IsolationCheckVerdict;
  anomaly: {
    label: AnomalyClass;
    title: string;
  };
  implicatedTransactions: string[];
  evidence: IsolationVerdictEvidence;
  summary: string;
  explanation: string;
  inspectFirst: string;
  limitations: string[];
}

export interface RealtimeIndex {
  pairs: number;
  links: number;
  // Each target follows every non-seed commit up to and including through.
  barriers: { through: string; targets: string[] }[];
}

export interface AnalysisResult {
  realtime?: RealtimeIndex;
  predicateGroups?: string[][];
  history: History;
  mode: IsolationMode;
  ok: boolean;
  verdict: IsolationVerdict;
  nodes: GraphNode[];
  edges: DependencyEdge[];
  cycles: CycleWitness[];
  orderWitness: OrderWitness | null;
  ignoredTransactions: string[];
  kindCounts: Record<EdgeKind, number>;
  validationNotes: string[];
}
