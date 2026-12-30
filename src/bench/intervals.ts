import type { History, Transaction } from "../core/types";

type Shape = "serial" | "overlap" | "rolling" | "waves" | "stale" | "wave-stale";

export function intervalHistory(shape: Shape, size: number): History {
  const transactions: Transaction[] = [{ id: "T0", commit: 0, ops: [{ type: "write", key: "gate", value: 0 }] }];
  for (let i = 1; i <= size; i++) {
    const begin =
      shape === "waves" || shape === "wave-stale"
        ? i <= size / 2
          ? 0
          : size / 2
        : shape === "overlap"
          ? 0
          : shape === "rolling"
            ? Math.max(0, i - 8)
            : i - 1;
    const ops: Transaction["ops"] = [{ type: "write", key: "k" + i, value: i }];
    if (shape === "stale" || shape === "wave-stale") {
      if (i === 1) ops.push({ type: "write", key: "gate", value: 1 });
      if (i === size) ops.unshift({ type: "read", key: "gate", value: 0, from: "T0" });
    }
    transactions.push({ id: "T" + i, begin, commit: i, ops });
  }
  return { name: shape, description: "Synthetic strict interval benchmark", mode: "strict-serializable", transactions };
}
