import { expect, it } from "vitest";
import { evaluatePredicateTruth } from "../src/core/predicate";

it("treats inherited JavaScript fields as missing columns", () => {
  for (const column of ["constructor", "toString", "__proto__"]) {
    expect(evaluatePredicateTruth({}, {column, op: "!=", value: 1})).toBe("unknown");
  }
  expect(evaluatePredicateTruth({constructor: 2}, {column: "constructor", op: "!=", value: 1})).toBe(true);
});
