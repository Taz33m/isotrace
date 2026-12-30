import { describe, expect, it } from "vitest";
import { edgeSignature, findCycleInComponent, tarjanScc, topologicalOrder } from "../src/core/graph";
import type { DependencyEdge } from "../src/core/types";

function edge(from: string, to: string, id: string): DependencyEdge {
  return { id, from, to, kind: "rw", reason: `${from} to ${to}` };
}

describe("graph utilities", () => {
  it("finds strongly connected components", () => {
    const edges = [edge("A", "B", "e1"), edge("B", "A", "e2"), edge("B", "C", "e3")];
    const components = tarjanScc({ nodes: ["A", "B", "C"], edges });
    expect(components.map((component) => component.sort()).sort()).toEqual([["A", "B"], ["C"]]);
  });

  it("extracts a concrete cycle from a component", () => {
    const edges = [edge("A", "B", "e1"), edge("B", "C", "e2"), edge("C", "A", "e3")];
    const cycle = findCycleInComponent(["A", "B", "C"], edges);
    expect(cycle?.map((candidate) => candidate.id)).toEqual(["e1", "e2", "e3"]);
  });

  it("returns a deterministic topological order for acyclic graphs", () => {
    const edges = [edge("B", "D", "e1"), edge("A", "C", "e2"), edge("C", "D", "e3")];
    expect(topologicalOrder(["D", "C", "B", "A"], edges)).toEqual(["A", "B", "C", "D"]);
  });

  it("returns null when topological ordering is impossible", () => {
    const edges = [edge("A", "B", "e1"), edge("B", "A", "e2")];
    expect(topologicalOrder(["A", "B"], edges)).toBeNull();
  });
});

it("agrees with independent transitive closure on seeded directed graphs", () => {
  let seed = 37;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const nodes = Array.from("abcdefgh");
  for (let trial = 0; trial < 120; trial++) {
    const edges = nodes.flatMap((a) => nodes.filter(() => random() < (trial % 6) / 15).map((b) => edge(a, b, a + b)));
    const paths = new Set(edges.map((e) => e.id));
    for (const k of nodes)
      for (const a of nodes)
        for (const b of nodes) {
          if (paths.has(a + k) && paths.has(k + b)) paths.add(a + b);
        }
    const components = tarjanScc({ nodes, edges });
    expect(components.flat().sort()).toEqual(nodes);
    for (const group of components) {
      const a = group[0];
      expect([...group].sort()).toEqual(nodes.filter((b) => a === b || (paths.has(a + b) && paths.has(b + a))));
      const witness = findCycleInComponent(group, edges);
      expect(!!witness).toBe(paths.has(a + a));
      witness?.forEach((e, i) => {
        expect(edges).toContain(e);
        expect(e.to).toBe(witness[(i + 1) % witness.length].from);
      });
    }
    const order = topologicalOrder(nodes, edges);
    expect(order === null).toBe(nodes.some((a) => paths.has(a + a)));
    if (order) {
      const remaining = new Set(nodes);
      for (const id of order) {
        expect(id).toBe(nodes.find((a) => remaining.has(a) && !edges.some((e) => remaining.has(e.from) && e.to === a)));
        remaining.delete(id);
      }
      expect(remaining.size).toBe(0);
    }
  }
});

it("keeps delimiter-bearing transaction IDs separate during deduplication", () => {
  const base = {kind:"rw" as const, reason:"same evidence"};
  expect(edgeSignature({...base,from:"x|y",to:"z"})).not.toBe(edgeSignature({...base,from:"x",to:"y|z"}));
});
