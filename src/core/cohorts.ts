import type { Transaction } from "./types";

// Only pure predicate readers can share a proof. Identical starts give them
// the same realtime predecessors. No member can depend on another member.
// Commit order puts the earliest finisher first, so it also has every
// outgoing realtime constraint of the other members.
export function predicateCohorts(transactions: Transaction[]): string[][] {
  const groups = new Map<string, string[]>();
  for (const tx of transactions) {
    const op = tx.ops[0];
    if (tx.id === "T0" || tx.ops.length !== 1 || op.type !== "predicate-read") continue;
    if (tx.begin !== undefined && tx.begin === tx.commit) continue;
    const signature = JSON.stringify([tx.begin, op.table, op.predicate, op.returnedRows]);
    const group = groups.get(signature) ?? [];
    group.push(tx.id);
    groups.set(signature, group);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

// Move the whole group to the first member's slot. Every incoming
// constraint is already satisfied there, and no writer moves earlier.
export function expandReaderOrder(order: string[], groups: string[][]): string[] {
  if (!groups.length) return order;
  const byId = new Map<string, string[]>();
  for (const group of groups) for (const id of group) byId.set(id, group);
  const seen = new Set<string[]>();
  const result: string[] = [];
  for (const id of order) {
    const group = byId.get(id);
    if (!group) result.push(id);
    else if (!seen.has(group)) {
      for (const member of group) result.push(member);
      seen.add(group);
    }
  }
  return result;
}
