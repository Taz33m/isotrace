import { normalizeHistory } from "../src/core/validate";
import { expect, it } from "vitest";
import { evaluatePredicateTruth, predicateRowIdentity } from "../src/core/predicate";

it("treats inherited JavaScript fields as missing columns", () => {
  for (const column of ["constructor", "toString", "__proto__"]) {
    expect(evaluatePredicateTruth({}, { column, op: "!=", value: 1 })).toBe("unknown");
  }
  expect(evaluatePredicateTruth({ constructor: 2 }, { column: "constructor", op: "!=", value: 1 })).toBe(true);
});

it("normalizes nested object keys without merging typed or ordered IDs", () => {
  expect(predicateRowIdentity([{ a: 1, b: 2 }])).toBe(predicateRowIdentity([{ b: 2, a: 1 }]));
  expect(predicateRowIdentity(["1", 1])).not.toBe(predicateRowIdentity([1, "1"]));
});

it("rejects ambiguous duplicate rows before choosing a proof", () => {
  expect(() =>
    normalizeHistory({
      name: "rows",
      description: "two versions",
      transactions: [
        {
          id: "R",
          ops: [
            {
              type: "predicate-read",
              table: "items",
              predicate: { column: "active", op: "=", value: true },
              returnedRows: [
                { id: 1, active: true },
                { id: 1, active: true, price: 3 },
              ],
            },
          ],
        },
      ],
    }),
  ).toThrow(/duplicate row id/);
});
