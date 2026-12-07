/* The kit's number formats and model checks, with failing examples. */

import { describe, expect, it } from "vitest";
import { checkDeclarations, checkDeclaredSources, findUnsourced, parseOutputRef } from "../src/checks.ts";
import { format, numBuilders, usDate } from "../src/num.ts";
import { checkModel } from "../src/release.ts";
import { validateSchema } from "../src/schema.ts";
import { readGolden } from "../src/fixtures.ts";
import { sampleDir, sampleProduct as product } from "./sample-product.ts";
import { clone } from "./helpers.ts";

const src = (kind: string, ref: string) => ({ kind, ref });
const n = (value: number, kind = "constant", ref = "maturityAge") => ({ value, display: String(value), source: src(kind, ref) });

describe("formats round once", () => {
  it.each([
    [format.wholeDollars, 97276.1500000001, "$97,276"],
    [format.wholeDollars, 2000000, "$2,000,000"],
    [format.wholeDollars, 0.5, "$1"],
    [format.wholeDollars, -1234.5, "-$1,235"],
    [format.wholeDollars, -0.4, "$0"],
    [format.dollarsAndCents, 1234.567, "$1,234.57"],
    [format.wholeNumber, 112042.225, "112,042"],
    [format.wholeNumber, 999.5, "1,000"],
    [format.percent2, 0.0585, "5.85%"],
    [format.percent2, 0.09, "9.00%"],
    [format.percent2, 0, "0.00%"],
    [format.percentWhole, 0.1, "10%"],
    [format.percentUpTo2, 0.01, "1%"],
    [format.percentUpTo2, 0.0125, "1.25%"],
    [format.percentUpTo2, 0.015, "1.5%"],
  ])("%#: %s -> %s", (f, v, out) => expect(f(v)).toBe(out));

  it("refuses values that cannot be printed", () => {
    expect(() => format.wholeDollars(Number.NaN)).toThrow();
    expect(() => format.wholeDollars(Number.POSITIVE_INFINITY)).toThrow();
  });

  it("prints US dates", () => {
    expect(usDate("2026-11-16")).toBe("11/16/2026");
    expect(usDate("not a date")).toBe("not a date");
  });

  it("builds a Num with its source and refuses one without a number", () => {
    const b = numBuilders<"Ledger", "Premium", "maturityAge", "issueAge">();
    expect(b.output(97276.15, "Ledger[3].CSV", format.wholeDollars)).toStrictEqual({ value: 97276.15, display: "$97,276", source: { kind: "output", ref: "Ledger[3].CSV" } });
    expect(b.request(100000, "Premium", format.wholeDollars).source).toStrictEqual({ kind: "request", ref: "Premium" });
    expect(b.constant(100, "maturityAge", format.wholeNumber).display).toBe("100");
    expect(b.derivation(-0, "issueAge", format.wholeNumber)).toStrictEqual({ value: 0, display: "0", source: { kind: "derivation", ref: "issueAge" } });
    expect(() => b.derivation(Number.NaN, "issueAge", format.wholeNumber)).toThrow(/not a finite number/);
    expect(() => b.request("1" as unknown as number, "Premium", format.wholeNumber)).toThrow(/not a finite number/);
  });
});

describe("findUnsourced (the bare-number check)", () => {
  it("passes a model whose only numbers are Num values", () => {
    expect(findUnsourced({ modelVersion: "1", a: n(1), b: [n(2), null, "3", true], c: { d: n(4) } })).toStrictEqual([]);
  });

  it.each([
    ["a bare number at the top", { modelVersion: "1", premium: 100000 }, "$.premium", /bare number 100000/],
    ["a bare number in a list", { modelVersion: "1", rows: [n(1), 2] }, "$.rows[1]", /bare number 2/],
    ["a bare number deep inside", { modelVersion: "1", a: { b: [{ c: 0 }] } }, "$.a.b[0].c", /bare number 0/],
    ["a Num with an extra key", { modelVersion: "1", x: { ...n(1), raw: "1" } }, "$.x", /exactly the keys value, display, source/],
    ["a Num with no source", { modelVersion: "1", x: { value: 1, display: "1" } }, "$.x", /exactly the keys/],
    ["a Num whose value is text", { modelVersion: "1", x: { value: "1", display: "1", source: src("constant", "a") } }, "$.x.value", /finite number/],
    ["a Num whose display is a number", { modelVersion: "1", x: { value: 1, display: 1, source: src("constant", "a") } }, "$.x.display", /must be a string/],
    ["a Num with an unknown source kind", { modelVersion: "1", x: n(1, "guess", "a") }, "$.x.source.kind", /one of output, request, constant, derivation/],
    ["a Num with an empty reference", { modelVersion: "1", x: n(1, "constant", "") }, "$.x.source.ref", /non-empty string/],
    ["a Num source with an extra key", { modelVersion: "1", x: { value: 1, display: "1", source: { kind: "constant", ref: "a", note: 2 } } }, "$.x.source", /exactly the keys kind, ref/],
    ["a half-built Num with only a display", { modelVersion: "1", x: { display: "5%" } }, "$.x", /exactly the keys/],
    ["no modelVersion", { a: n(1) }, "$.modelVersion", /modelVersion/],
    ["a modelVersion that is a number", { modelVersion: 1 }, "$.modelVersion", /modelVersion/],
  ])("finds %s", (_why, model, path, message) => {
    const problems = findUnsourced(model);
    const hit = problems.find((p) => p.path === path);
    expect(hit, JSON.stringify(problems)).toBeDefined();
    expect(hit?.message).toMatch(message);
  });

  it("refuses a model that is not an object", () => {
    expect(findUnsourced([1])).toStrictEqual([{ path: "$", message: "the model must be a JSON object" }]);
  });

  it("finds a bare number put into a real model", () => {
    const model = clone(readGolden(sampleDir, "single")) as { ledger: Record<string, unknown>[] };
    (model.ledger[4] as Record<string, unknown>).accountValue = 123.45;
    expect(findUnsourced(model)).toStrictEqual([{ path: "$.ledger[4].accountValue", message: "bare number 123.45: every number must be a Num with a source" }]);
  });
});

describe("checkDeclaredSources (every source is declared)", () => {
  const declared = { outputs: ["Ledger", "MVAGraph"], constants: ["maturityAge"], derivations: ["issueAge"], requestFields: ["Premium"] };

  it("passes declared sources", () => {
    const model = {
      modelVersion: "1",
      a: n(1, "output", "Ledger[3].Contract Value"),
      b: n(1, "output", "MVAGraph"),
      c: n(1, "constant", "maturityAge"),
      d: n(1, "derivation", "issueAge"),
      e: n(1, "request", "Premium"),
    };
    expect(checkDeclaredSources(model, declared)).toStrictEqual([]);
  });

  it.each([
    ["an undeclared constant", n(1, "constant", "freeLunch"), /constant "freeLunch" is not declared/],
    ["an undeclared derivation", n(1, "derivation", "guess"), /derivation "guess" is not declared/],
    ["an output the release does not declare", n(1, "output", "Rates[0].Rate"), /output "Rates" is not a declared workbook output/],
    ["an output with a malformed path", n(1, "output", "Ledger[x].CSV"), /not a name followed by/],
    ["a request field the contract does not have", n(1, "request", "Bonus"), /request field "Bonus" is not in the request contract/],
  ])("finds %s", (_why, num, message) => {
    const problems = checkDeclaredSources({ modelVersion: "1", x: num }, declared);
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toMatch(message);
  });

  it("finds an undeclared source put into a real model", () => {
    const model = clone(readGolden(sampleDir, "single")) as { summary: { maturityAge: { source: { ref: string } } }; ledger: { accountValue: { source: { ref: string } } }[] };
    model.summary.maturityAge.source.ref = "retirementAge";
    model.ledger[0]!.accountValue.source.ref = "Chart[0].Value";
    const problems = checkModel(product, "illustrate", model);
    expect(problems.map((p) => p.path)).toStrictEqual(["$.summary.maturityAge", "$.ledger[0].accountValue"]);
  });

  it("reads output references", () => {
    expect(parseOutputRef("Ledger[3].Contract Value")).toStrictEqual({ name: "Ledger", pathOk: true });
    expect(parseOutputRef("Ledger")).toStrictEqual({ name: "Ledger", pathOk: true });
    expect(parseOutputRef("Ledger.")).toStrictEqual({ name: "Ledger", pathOk: false });
    expect(parseOutputRef("[0]")).toStrictEqual({ name: "", pathOk: false });
  });
});

describe("checkDeclarations", () => {
  it("passes a real product", () => {
    expect(checkDeclarations(product)).toStrictEqual([]);
  });

  it("finds bad names, duplicates and missing reasons", () => {
    const problems = checkDeclarations({
      constants: [
        { name: "Rate", value: 1, reason: "x" },
        { name: "rate", value: 1, reason: "" },
        { name: "nothing", value: undefined, reason: "x" },
      ],
      derivations: [
        { name: "rate", rule: "r", reason: "x" },
        { name: "noRule", rule: " ", reason: "x" },
      ],
    });
    expect(problems.map((p) => `${p.path}: ${p.message}`)).toStrictEqual([
      'constants[0]: name "Rate" must match ^[a-z][A-Za-z0-9]*$',
      "constants[1]: needs a reason",
      "constants[2]: needs a value",
      'derivations[0]: name "rate" is used twice across constants and derivations',
      "derivations[1]: needs a rule",
    ]);
  });
});

describe("the JSON Schema checker", () => {
  it("refuses keywords it does not check", () => {
    expect(() => validateSchema({ type: "object", propertyNames: { pattern: "^a" } }, {})).toThrow(/Unsupported schema keyword "propertyNames"/);
  });

  it("does not find names every object inherits as properties", () => {
    const schema = { type: "object", required: ["toString"], properties: { a: { type: "number" } }, additionalProperties: false };
    expect(validateSchema(schema, {}).map((p) => p.message)).toStrictEqual(["is required"]);
    expect(validateSchema(schema, JSON.parse('{"constructor": 1, "toString": 2}')).map((p) => p.path)).toStrictEqual(["$.constructor", "$.toString"]);
  });

  it("checks the keywords the contracts use", () => {
    const schema = {
      $defs: { pos: { type: "number", exclusiveMinimum: 0 } },
      type: "object",
      required: ["a"],
      properties: { a: { $ref: "#/$defs/pos" }, b: { enum: [1, 2] }, c: { type: ["string", "null"], pattern: "^x" } },
      additionalProperties: false,
      allOf: [{ if: { properties: { b: { const: 2 } }, required: ["b"] }, then: { required: ["c"] } }],
    };
    expect(validateSchema(schema, { a: 1, b: 1 })).toStrictEqual([]);
    expect(validateSchema(schema, { a: 0 }).map((p) => p.path)).toStrictEqual(["$.a"]);
    expect(validateSchema(schema, { a: 1, b: 2 }).map((p) => p.path)).toStrictEqual(["$.c"]);
    expect(validateSchema(schema, { a: 1, z: 1 }).map((p) => p.path)).toStrictEqual(["$.z"]);
    expect(validateSchema(schema, { a: 1, c: "y" }).map((p) => p.path)).toStrictEqual(["$.c"]);
  });
});
