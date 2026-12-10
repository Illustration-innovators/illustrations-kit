import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { matchElement, resolvePath, reviewKey, traceCoverage, traceElements, traceProblems, type TraceRule } from "../src/trace.ts";

const vectors = JSON.parse(readFileSync(new URL("./trace-vectors.json", import.meta.url), "utf8")) as {
  model: unknown;
  rules: TraceRule[];
  elements: string[];
  expected: unknown[];
  invalid: { rules: unknown; problems: number }[];
};

describe("trace map (shared vectors)", () => {
  it("the vector rules are valid", () => {
    expect(traceProblems(vectors.rules)).toEqual([]);
  });

  it("traces every vector element exactly", () => {
    expect(traceElements(vectors.rules, vectors.elements, vectors.model)).toEqual(vectors.expected);
  });

  it.each(vectors.invalid.map((v, i) => [i, v] as const))("refuses invalid rules %i", (_, v) => {
    expect(traceProblems(v.rules)).toHaveLength(v.problems);
  });
});

describe("trace map helpers", () => {
  it("review-key matches lib/review.typ", () => {
    expect(reviewKey("Premium Bonus Amount")).toBe("premium-bonus-amount");
    expect(reviewKey("  Year 7 ")).toBe("year-7");
  });

  it("matches patterns", () => {
    expect(matchElement("a.{x}.c", "a.b.c")).toEqual({ x: "b" });
    expect(matchElement("a.*", "a.b.c")).toBeNull();
    expect(matchElement("a.**", "a")).toBeNull();
    expect(matchElement("a.**", "a.b.c")).toEqual({});
  });

  it("resolves selectors", () => {
    const model = { rows: [{ k: "A b" }, { k: "x" }] };
    expect(resolvePath(model, "rows[k=a-b]").map(([p]) => p)).toEqual(["rows[0]"]);
    expect(resolvePath(model, "rows[*].k").map(([p]) => p)).toEqual(["rows[0].k", "rows[1].k"]);
    expect(resolvePath(model, "rows[5]")).toEqual([]);
  });

  it("reports coverage", () => {
    const rules: TraceRule[] = [{ element: "a", model: ["x"] }, { element: "b", model: ["nothing"] }, { element: "c", model: ["x"] }];
    expect(traceCoverage(rules, [{ elementIds: ["a", "b", "d"], model: { x: 1 } }])).toEqual({ unusedRules: [2], emptyRules: [1], unmapped: ["d"] });
  });
});
