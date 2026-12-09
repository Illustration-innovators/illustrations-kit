/* Placeholder answers for design mode (src/placeholders.ts), with the
   format's own examples written out by hand, and the kit's design-mode helpers (src/design.ts).
   The cross-repository check is the shared vector file
   (design-review-vectors.test.ts), which the portal tests too. */

import { describe, expect, it } from "vitest";
import { DESIGN_WORKBOOK_VERSION, SAMPLE_WORKBOOK_VERSION, designLedgerRows, isDesignPreview, isSamplePreview } from "../src/design.ts";
import { BLANK_DISPLAY, blank, blankLabel, format, numBuilders } from "../src/num.ts";
import { caseFor, conditionMatches, designAnswers2, designOutputs1, placeholderOutputs, sampleAnswers2, sampleOutputs, sampleOutputs1, type PlaceholderRules } from "../src/placeholders.ts";

const V2 = {
  outputs: {
    Rates: [
      { "Segment #": "PremBonus", "Current Cap/Par Rate": 0.1 },
      { "Segment #": "S1", "Current Cap/Par Rate": 0.2 },
    ],
    Totals: { Max: 9, Name: "n" },
  },
  rules: {
    keepColumns: { Rates: ["Segment #"], Totals: ["*"] },
    set: [
      {
        when: { field: "ProductCode", equals: "FIA Accum with Bonus" },
        run: "current",
        output: "Rates",
        match: { "Segment #": "PremBonus" },
        column: "Current Cap/Par Rate",
        value: 0.12,
      },
    ],
  } as PlaceholderRules,
  request: { ProductCode: "FIA Accum with Bonus" },
};

describe("placeholderOutputs: the written-out examples", () => {
  it("V1 (contract 1): numbers to 0 except kept columns; text, null and set values", () => {
    const outputs = { Rate: 0.045, Label: "Guaranteed", Ledger: [{ Year: 1, Value: 1045.5, Note: "x" }, { Year: 2, Value: 1093.1, Note: null }] };
    const rules: PlaceholderRules = { keepColumns: { Ledger: ["Year"] }, set: [{ output: "Rate", value: 0.05 }] };
    expect(placeholderOutputs(outputs, rules, { ProductCode: "A" }, null)).toEqual({
      Rate: 0.05,
      Label: "Guaranteed",
      Ledger: [{ Year: 1, Value: 0, Note: "x" }, { Year: 2, Value: 0, Note: null }],
    });
    // The captured outputs are not changed.
    expect(outputs.Ledger[0]!.Value).toBe(1045.5);
  });

  it("V2 (contract 2): a rule with when and run sets the matching row", () => {
    expect(placeholderOutputs(V2.outputs, V2.rules, V2.request, "current")).toEqual({
      Rates: [
        { "Segment #": "PremBonus", "Current Cap/Par Rate": 0.12 },
        { "Segment #": "S1", "Current Cap/Par Rate": 0 },
      ],
      Totals: { Max: 9, Name: "n" },
    });
  });

  it("V3: the rule names another run, so it is skipped and both rates are 0", () => {
    expect(placeholderOutputs(V2.outputs, V2.rules, V2.request, "guaranteed")).toEqual({
      Rates: [
        { "Segment #": "PremBonus", "Current Cap/Par Rate": 0 },
        { "Segment #": "S1", "Current Cap/Par Rate": 0 },
      ],
      Totals: { Max: 9, Name: "n" },
    });
  });

  it("V4: a match no row has is an error", () => {
    const rules = { ...V2.rules, set: [{ ...V2.rules.set[0]!, match: { "Segment #": "Nope" } }] };
    expect(() => placeholderOutputs(V2.outputs, rules, V2.request, "current")).toThrow("placeholder: no row of Rates matches");
  });

  it("contract 1: a rule with run never applies", () => {
    expect(placeholderOutputs(V2.outputs, V2.rules, V2.request, null).Rates).toEqual([
      { "Segment #": "PremBonus", "Current Cap/Par Rate": 0 },
      { "Segment #": "S1", "Current Cap/Par Rate": 0 },
    ]);
  });

  it("a rule whose when does not match is skipped", () => {
    expect((placeholderOutputs(V2.outputs, V2.rules, { ProductCode: "FIA GLWB" }, "current").Rates as { "Current Cap/Par Rate": number }[])[0]!["Current Cap/Par Rate"]).toBe(0);
  });

  it("refuses a rule for an absent output, a table rule without a column, and a column on a scalar", () => {
    expect(() => placeholderOutputs({ A: 1 }, { keepColumns: {}, set: [{ output: "B", value: 1 }] }, {}, null)).toThrow("placeholder: no output B");
    expect(() => placeholderOutputs({ T: [{ k: 1 }] }, { keepColumns: {}, set: [{ output: "T", value: 1 }] }, {}, null)).toThrow("placeholder: column required for table T");
    expect(() => placeholderOutputs({ A: 1 }, { keepColumns: {}, set: [{ output: "A", column: "x", value: 1 }] }, {}, null)).toThrow(/placeholder: A is not a table/);
  });

  it("blanks numbers nested in objects and lists, and keeps a key at any depth", () => {
    expect(placeholderOutputs({ T: [{ a: { Year: 3, v: [1, 2] } }] }, { keepColumns: { T: ["Year"] }, set: [] }, {}, null)).toEqual({ T: [{ a: { Year: 3, v: [0, 0] } }] });
  });
});

describe("conditions and the base case", () => {
  const request = { ProductCode: "FIA GLWB", Duration: 7, Flag: true, Empty: null };
  it("equals, notEquals and in use strict equality; a missing field is undefined", () => {
    expect(conditionMatches({ field: "Duration", equals: 7 }, request)).toBe(true);
    expect(conditionMatches({ field: "Duration", equals: "7" }, request)).toBe(false);
    expect(conditionMatches({ field: "Empty", equals: null }, request)).toBe(true);
    expect(conditionMatches({ field: "Missing", equals: null }, request)).toBe(false);
    expect(conditionMatches({ field: "Duration", notEquals: 5 }, request)).toBe(true);
    expect(conditionMatches({ field: "Missing", notEquals: 5 }, request)).toBe(true);
    expect(conditionMatches({ field: "ProductCode", in: ["FIA Accum", "FIA GLWB"] }, request)).toBe(true);
    expect(conditionMatches({ field: "ProductCode", in: ["FIA Accum"] }, request)).toBe(false);
  });
  it("all and any", () => {
    expect(conditionMatches({ all: [{ field: "Flag", equals: true }, { field: "Duration", equals: 7 }] }, request)).toBe(true);
    expect(conditionMatches({ all: [{ field: "Flag", equals: true }, { field: "Duration", equals: 5 }] }, request)).toBe(false);
    expect(conditionMatches({ any: [{ field: "Flag", equals: false }, { field: "Duration", equals: 7 }] }, request)).toBe(true);
  });
  it("caseFor: the first matching base, else the default", () => {
    const review = {
      bases: [
        { when: { field: "ProductCode", equals: "FIA Accum" }, case: "base" },
        { when: { field: "ProductCode", equals: "FIA GLWB" }, case: "glwb" },
        { when: { field: "Duration", equals: 7 }, case: "never-reached" },
      ],
      defaultCase: "fallback",
    };
    expect(caseFor(review, request)).toBe("glwb");
    expect(caseFor(review, { ProductCode: "Other" })).toBe("fallback");
  });
});

describe("design mode in shape", () => {
  it("designOutputs1 and designAnswers2 report the workbook version \"design\"", () => {
    const one = designOutputs1({ Rate: 0.05 }, { keepColumns: {}, set: [] }, {}, "2026-11-23");
    expect(one).toEqual({ outputs: { Rate: 0 }, context: { preparedOn: "2026-11-23", workbookVersion: DESIGN_WORKBOOK_VERSION } });
    expect(isDesignPreview(one.context)).toBe(true);
    const answers = designAnswers2({ current: { outputs: V2.outputs }, guaranteed: { outputs: V2.outputs } }, ["current", "guaranteed"], V2.rules, V2.request);
    expect(Object.keys(answers)).toEqual(["current", "guaranteed"]);
    expect(answers.current!.workbookVersion).toBe("design");
    expect(isDesignPreview(answers)).toBe(true);
    expect(() => designAnswers2({ current: { outputs: V2.outputs } }, ["current", "rates"], V2.rules, V2.request)).toThrow("no answer for run rates");
  });
  it("blankTo (the build's trace only) blanks to another number; the contract's 0 is the default", () => {
    expect(placeholderOutputs({ Rate: 0.05, T: [{ Year: 1, v: 2 }] }, { keepColumns: { T: ["Year"] }, set: [] }, {}, null, 7)).toEqual({ Rate: 7, T: [{ Year: 1, v: 7 }] });
    expect(designOutputs1({ Rate: 0.05 }, { keepColumns: {}, set: [{ output: "Rate", value: 0 }] }, {}, "2026-11-23", 7).outputs).toEqual({ Rate: 0 });
  });
  it("sample mode keeps the numbers, applies set, and reports the workbook version \"sample\"", () => {
    const rules: PlaceholderRules = { keepColumns: { T: ["Year"] }, set: [{ output: "Rate", value: 0.07 }] };
    const outputs = { Rate: 0.05, T: [{ Year: 1, v: 2 }] };
    expect(sampleOutputs(outputs, rules, {}, null)).toEqual({ Rate: 0.07, T: [{ Year: 1, v: 2 }] });
    expect(outputs.Rate).toBe(0.05);
    const one = sampleOutputs1(outputs, rules, {}, "2026-11-23");
    expect(one.context).toEqual({ preparedOn: "2026-11-23", workbookVersion: SAMPLE_WORKBOOK_VERSION });
    expect(isDesignPreview(one.context)).toBe(true);
    expect(isSamplePreview(one.context)).toBe(true);
    const answers = sampleAnswers2({ current: { outputs: V2.outputs }, guaranteed: { outputs: V2.outputs } }, ["current", "guaranteed"], V2.rules, V2.request);
    expect(answers.current!.workbookVersion).toBe("sample");
    expect(isDesignPreview(answers)).toBe(true);
    expect(isSamplePreview(answers)).toBe(true);
    expect(isSamplePreview(designAnswers2({ current: { outputs: V2.outputs } }, ["current"], V2.rules, V2.request))).toBe(false);
    expect(() => sampleAnswers2({ current: { outputs: V2.outputs } }, ["current", "rates"], V2.rules, V2.request)).toThrow("no answer for run rates");
  });
  it("isDesignPreview is false for real contexts and answers", () => {
    expect(isDesignPreview({ preparedOn: "2026-11-23", workbookVersion: "0.9.0" })).toBe(false);
    expect(isDesignPreview({ preparedOn: "2026-11-23", workbookVersion: null })).toBe(false);
    expect(isDesignPreview({ current: { outputs: {}, workbookVersion: "0.9.0" } })).toBe(false);
    expect(isDesignPreview(null)).toBe(false);
  });
  it("blank prints an em dash with the value 0 and the source kept; blankLabel keeps the value", () => {
    const n = numBuilders<"Rate", never, never, "scale">();
    expect(BLANK_DISPLAY).toBe("—");
    expect(blank(n.output(0.045, "Rate", format.percent2))).toEqual({ value: 0, display: "—", source: { kind: "output", ref: "Rate" } });
    expect(blankLabel(n.derivation(5000, "scale", format.wholeDollars))).toEqual({ value: 5000, display: "—", source: { kind: "derivation", ref: "scale" } });
  });
});

describe("designLedgerRows: a ledger's rows for the request's issue age", () => {
  const columns = { year: "Year", age: "Age", issue: "Issue", maturity: "Maturity" };
  const base = [
    { Year: "Issue", Age: 25, Value: 0, Note: "n" },
    ...[1, 2, 3, 10, 20, 30].map((y) => ({ Year: y, Age: 25 + y, Value: 0, Note: "n" })),
    { Year: "Maturity", Age: 95, Value: 0, Note: "n" },
  ];
  const keys = (rows: { Year: unknown; Age: unknown }[]) => rows.map((r) => `${String(r.Year)}/${String(r.Age)}`).join(",");
  it("keeps every year below the maturity age, at the issue age plus the year", () => {
    expect(keys(designLedgerRows(base, columns, 60))).toBe("Issue/60,1/61,2/62,3/63,10/70,20/80,30/90,Maturity/95");
    expect(keys(designLedgerRows(base, columns, 82))).toBe("Issue/82,1/83,2/84,3/85,10/92,Maturity/95");
    expect(keys(designLedgerRows(base, columns, 25))).toBe(keys(base));
  });
  it("copies the other columns from the first row, and never changes the rows it was given", () => {
    const rows = designLedgerRows(base, columns, 70);
    expect(rows.every((r) => r.Value === 0 && r.Note === "n")).toBe(true);
    expect(base[1]).toEqual({ Year: 1, Age: 26, Value: 0, Note: "n" });
  });
  it("with keepValues (sample mode) each row keeps its own base row's other columns", () => {
    const valued = base.map((r, i) => ({ ...r, Value: i * 100 }));
    const rows = designLedgerRows(valued, columns, 82, { keepValues: true });
    expect(rows.map((r) => `${String(r.Year)}/${r.Age}/${r.Value}`).join(",")).toBe("Issue/82/0,1/83/100,2/84/200,3/85/300,10/92/400,Maturity/95/700");
    expect(designLedgerRows(valued, columns, 82).every((r) => r.Value === 0)).toBe(true);
  });
  it("refuses rows with no issue or maturity row", () => {
    expect(() => designLedgerRows(base.slice(1), columns, 60)).toThrow(/no Issue or Maturity row/);
  });
});
