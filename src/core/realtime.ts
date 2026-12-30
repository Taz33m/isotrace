import type { DependencyEdge, RealtimeIndex, Transaction } from "./types";

export interface Timeline {
  checkpoints: Set<string>;
  links: DependencyEdge[];
  index: RealtimeIndex;
}

function relation(before: Transaction, after: Transaction, id: string): DependencyEdge {
  return {
    id,
    from: before.id,
    to: after.id,
    kind: "rt",
    reason: `${before.id} committed at ${before.commit}. ${after.id} began at ${after.begin}, so realtime requires ${before.id} first.`,
  };
}

// Committed non-seed transactions are in unique commit order. Each transaction
// must follow one prefix of this array. Exclude self even at zero duration.
function prefixLengths(ordered: Transaction[]): number[] {
  return ordered.map((after, i) => {
    let lo = 0;
    let hi = i;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (ordered[mid].commit! <= after.begin!) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  });
}

// Keep small graphs explicit. Stop before allocating more than a linear
// budget of pairs, even for a single dense barrier.
function directSuccessors(ordered: Transaction[], lengths: number[], budget: number) {
  const successors = ordered.map(() => [] as number[]);
  for (let i = 0; i < ordered.length; i++) {
    let latestBegin = -Infinity;
    for (let j = lengths[i] - 1; j >= 0; j--) {
      const before = ordered[j];
      // Every earlier commit is now covered via an eligible successor.
      if (before.commit! <= latestBegin) break;
      if (--budget < 0) return null;
      successors[j].push(i);
      latestBegin = Math.max(latestBegin, before.begin!);
    }
  }
  return successors;
}

export function addRealtime(
  transactions: Transaction[],
  edges: DependencyEdge[],
  notes: string[],
  budget?: number,
): Timeline | undefined {
  const ordered = transactions.filter((tx) => tx.id !== "T0");
  const lengths = prefixLengths(ordered);
  const pairs = lengths.reduce((sum, length) => sum + length, 0);
  const successors = directSuccessors(ordered, lengths, budget ?? 3 * ordered.length);
  if (successors) {
    const start = edges.length;
    successors.forEach((targets, i) => {
      for (const target of targets) edges.push(relation(ordered[i], ordered[target], `e${edges.length + 1}`));
    });
    const implied = pairs - (edges.length - start);
    if (implied)
      notes.push(
        `Realtime graph omits ${implied} pairs implied by paths through other transactions. Counts include direct edges only.`,
      );
    return;
  }

  // Checkpoint k means that the first k commits have all happened. Link
  // only newly included commits into it and inherit the earlier prefix.
  const groups = new Map<number, string[]>();
  lengths.forEach((length, i) => {
    if (!length) return;
    const targets = groups.get(length) ?? [];
    targets.push(ordered[i].id);
    groups.set(length, targets);
  });
  const checkpoints = new Set<string>();
  const taken = new Set(transactions.map((tx) => tx.id));
  const links: DependencyEdge[] = [];
  const barriers: RealtimeIndex["barriers"] = [];
  function link(from: string, to: string) {
    links.push({ id: `internal-${links.length}`, from, to, kind: "rt", reason: "" });
  }
  let cursor = 0;
  let previous: string | undefined;
  let counter = 0;
  for (const [length, targets] of [...groups].sort(([a], [b]) => a - b)) {
    let id: string;
    do {
      id = `@time-${counter++}`;
    } while (taken.has(id));
    checkpoints.add(id);
    if (previous !== undefined) link(previous, id);
    while (cursor < length) link(ordered[cursor++].id, id);
    for (const target of targets) link(id, target);
    barriers.push({ through: ordered[length - 1].id, targets });
    previous = id;
  }
  notes.push(
    `Realtime order uses ${links.length} internal links for ${pairs} pairs. Edge counts include only materialized dependencies and proof steps. See realtime.barriers in JSON.`,
  );
  return { checkpoints, links, index: { pairs, links: links.length, barriers } };
}

// Rotate at a real transaction so even a path split across the end of a
// cycle becomes one timestamp-backed proof step with real endpoints.
export function projectCycle(
  cycle: DependencyEdge[],
  timeline: Timeline,
  byId: Map<string, Transaction>,
  edges: DependencyEdge[],
): DependencyEdge[] {
  const first = cycle.findIndex((e) => !timeline.checkpoints.has(e.from));
  if (first < 0) throw new Error("Checkpoint chain must be acyclic");
  const proof: DependencyEdge[] = [];
  let source = cycle[first].from;
  for (let i = 0; i < cycle.length; i++) {
    const edge = cycle[(first + i) % cycle.length];
    if (timeline.checkpoints.has(edge.to)) continue;
    if (edge.kind === "rt") {
      const before = byId.get(source)!;
      const after = byId.get(edge.to)!;
      if (before.commit! > after.begin! || source === edge.to) throw new Error("Invalid realtime projection");
      const step = relation(before, after, `e${edges.length + 1}`);
      edges.push(step);
      proof.push(step);
    } else proof.push(edge);
    source = edge.to;
  }
  return proof;
}
