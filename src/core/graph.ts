import type { DependencyEdge } from "./types";

export interface DirectedGraph {
  nodes: string[];
  edges: DependencyEdge[];
}

export function tarjanScc(graph: DirectedGraph): string[][] {
  let index = 0;
  const stack: string[] = [];
  const onStack = new Set<string>();
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const components: string[][] = [];
  const outgoing = adjacency(graph.edges);

  // A frame remembers where to resume after visiting a child.
  const frames: { node: string; cursor: number }[] = [];
  function enter(node: string): void {
    frames.push({ node, cursor: 0 });
    indices.set(node, index);
    lowlink.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);
  }

  for (const root of graph.nodes) {
    if (indices.has(root)) continue;
    enter(root);
    while (frames.length) {
      const frame = frames[frames.length - 1];
      const node = frame.node;
      const edge = outgoing.get(node)?.[frame.cursor++];
      if (edge) {
        if (!indices.has(edge.to)) enter(edge.to);
        else if (onStack.has(edge.to)) {
          lowlink.set(node, Math.min(lowlink.get(node)!, indices.get(edge.to)!));
        }
        continue;
      }

      frames.pop();
      const parent = frames.at(-1);
      if (parent) {
        lowlink.set(parent.node, Math.min(lowlink.get(parent.node)!, lowlink.get(node)!));
      }
      if (lowlink.get(node) === indices.get(node)) {
        const component: string[] = [];
        let current: string;
        do {
          current = stack.pop()!;
          onStack.delete(current);
          component.push(current);
        } while (current !== node);
        components.push(component);
      }
    }
  }

  return components;
}

export function findCycleInComponent(component: string[], edges: DependencyEdge[]): DependencyEdge[] | null {
  const allowed = new Set(component);
  const outgoing = adjacency(edges.filter((edge) => allowed.has(edge.from) && allowed.has(edge.to)));

  const visited = new Set<string>();
  const active = new Map<string, number>();
  const path: DependencyEdge[] = [];
  for (const start of component) {
    if (visited.has(start)) continue;
    visited.add(start);
    active.set(start, 0);
    const frames = [{ node: start, cursor: 0 }];
    while (frames.length) {
      const frame = frames[frames.length - 1];
      const edge = outgoing.get(frame.node)?.[frame.cursor++];
      if (!edge) {
        active.delete(frame.node);
        frames.pop();
        path.pop();
        continue;
      }
      const offset = active.get(edge.to);
      if (offset !== undefined) return path.slice(offset).concat(edge);
      if (visited.has(edge.to)) continue;
      path.push(edge);
      active.set(edge.to, path.length);
      visited.add(edge.to);
      frames.push({ node: edge.to, cursor: 0 });
    }
  }

  return null;
}

export function edgeSignature(edge: Omit<DependencyEdge, "id">): string {
  return JSON.stringify([edge.kind, edge.from, edge.to, edge.key, edge.reason, edge.rowId, edge.predicate]);
}

export function topologicalOrder(nodes: string[], edges: DependencyEdge[]): string[] | null {
  const uniqueNodes = Array.from(new Set(nodes)).sort((a, b) => a.localeCompare(b));
  const incomingCount = new Map(uniqueNodes.map((node) => [node, 0]));
  const outgoing = new Map<string, string[]>();

  for (const edge of edges) {
    if (!incomingCount.has(edge.from) || !incomingCount.has(edge.to)) continue;
    incomingCount.set(edge.to, (incomingCount.get(edge.to) ?? 0) + 1);
    const bucket = outgoing.get(edge.from) ?? [];
    bucket.push(edge.to);
    outgoing.set(edge.from, bucket);
  }
  for (const bucket of outgoing.values()) {
    bucket.sort((a, b) => a.localeCompare(b));
  }

  const ready = uniqueNodes.filter((node) => incomingCount.get(node) === 0);
  const order: string[] = [];
  while (ready.length > 0) {
    const node = popMinimum(ready);
    order.push(node);
    for (const next of outgoing.get(node) ?? []) {
      const count = (incomingCount.get(next) ?? 0) - 1;
      incomingCount.set(next, count);
      if (count === 0) pushReady(ready, next);
    }
  }

  return order.length === uniqueNodes.length ? order : null;
}

// The initial sorted ready list is already a min-heap.
function pushReady(heap: string[], value: string) {
  let i = heap.length;
  while (i > 0) {
    const parent = Math.floor((i - 1) / 2);
    if (heap[parent].localeCompare(value) <= 0) break;
    heap[i] = heap[parent];
    i = parent;
  }
  heap[i] = value;
}

function popMinimum(heap: string[]): string {
  const first = heap[0];
  const last = heap.pop()!;
  if (!heap.length) return first;
  let i = 0;
  while (2 * i + 1 < heap.length) {
    let child = 2 * i + 1;
    if (child + 1 < heap.length && heap[child + 1].localeCompare(heap[child]) < 0) child++;
    if (last.localeCompare(heap[child]) <= 0) break;
    heap[i] = heap[child];
    i = child;
  }
  heap[i] = last;
  return first;
}

function adjacency(edges: DependencyEdge[]): Map<string, DependencyEdge[]> {
  const out = new Map<string, DependencyEdge[]>();
  for (const edge of edges) {
    const bucket = out.get(edge.from) ?? [];
    bucket.push(edge);
    out.set(edge.from, bucket);
  }
  for (const bucket of out.values()) {
    bucket.sort((a, b) => a.to.localeCompare(b.to) || a.kind.localeCompare(b.kind) || (a.key ?? "").localeCompare(b.key ?? ""));
  }
  return out;
}
