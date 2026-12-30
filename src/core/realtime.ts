import type { DependencyEdge, Transaction } from "./types";

// Input is normalized: committed, finite intervals in unique commit order.
// T0 supplies versions but participates in no realtime comparisons.
export function addRealtimeEdges(transactions: Transaction[], add: (edge: Omit<DependencyEdge, "id">) => void): number {
  const ordered = transactions.filter((tx) => tx.id !== "T0");
  let implied = 0;
  for (let i = 0; i < ordered.length; i++) {
    const after = ordered[i];
    // Find the end of the eligible prefix, excluding self even if duration is zero.
    let lo = 0;
    let hi = i;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (ordered[mid].commit! <= after.begin!) lo = mid + 1;
      else hi = mid;
    }

    // A predecessor P is redundant exactly when another eligible Q begins
    // at or after P commits. Q must occur later in commit order, so scanning
    // backwards finds it first. Once P is covered, so is the entire prefix.
    let latestBegin = -Infinity;
    for (let j = lo - 1; j >= 0; j--) {
      const before = ordered[j];
      if (before.commit! <= latestBegin) {
        implied += j + 1;
        break;
      }
      add({
        from: before.id,
        to: after.id,
        kind: "rt",
        reason: `${before.id} committed at ${before.commit}. ${after.id} began at ${after.begin}, so realtime requires ${before.id} first.`,
      });
      latestBegin = Math.max(latestBegin, before.begin!);
    }
  }
  return implied;
}
