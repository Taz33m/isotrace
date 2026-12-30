import type { History, Transaction } from "../core/types";

export function sparseHistory(shape: "current" | "stale" | "independent", n = 12000): History {
  const transactions: Transaction[] = [{ id: "T0", commit: 0, ops: [{ type: "write", key: "gate", value: 0 }] }];
  for (let i = 1; i <= n; i++) {
    const ops: Transaction["ops"] = [];
    if (shape !== "independent" && i > 1) ops.push({ type: "read", key: "k" + (i - 1), from: "T" + (i - 1), value: i - 1 });
    if (i === 1) ops.push({ type: "write", key: "gate", value: 1 });
    if (i === n && shape !== "independent") {
      const value = shape === "stale" ? 0 : 1;
      ops.push({ type: "read", key: "gate", from: "T" + value, value });
    }
    ops.push({ type: "write", key: "k" + i, value: i });
    transactions.push({ id: "T" + i, begin: 1, commit: i + 1, ops });
  }
  return { name: shape, description: "Sparse history", mode: "serializable", transactions };
}
