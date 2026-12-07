/* The PDF design review's file (src/review.ts): review.ts checked and
   written as review.json, kept out of logic.mjs, and design mode run on
   the saved cases (src/release.ts, designModelsFor). The rules are tried
   on made-up targets and on the small made-up samples (sample-one,
   contract 1; sample-runs, contract 2), the build on temporary copies.
   A whole product with review.json is sample-document; its design suite
   runs in design-suite.test.ts. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { reviewElementProblems } from "../src/print.ts";
import { baseFieldProblems, blankFontProblems, buildRelease, bundleLogic, designModelsFor, keepColumnProblems, keptRef, outputOfRef, reviewTargetOf, reviewTargetOfRelease, verifyReleaseDir } from "../src/release.ts";
import { fillRevealedSamples, loadReviewExport, REVIEW_LIMITS, reviewJson, reviewProblems, type ReviewFileV1, type ReviewTarget } from "../src/review.ts";
import { fieldIn, personInputs, selectOptions } from "../src/review-inputs.ts";
import { clone, projectCopy } from "./helpers.ts";
import { loadSourceLogic } from "../src/release.ts";
import { oneDir, oneKey, oneProduct, oneRoot, runsDir, runsKey, runsLogic, runsProduct, runsRoot, sampleKey, sampleRoot } from "./sample-product.ts";
import type { Logic, Model } from "../src/types.ts";

const COMMIT = "a".repeat(40);

const target: ReviewTarget = {
  documents: ["illustration"],
  operations: {
    illustrate: {
      requestProperties: { ProductCode: { enum: ["A", "B"] }, Premium: { type: "number" }, AllocFixed: { type: "integer" }, Alloc1: { type: "integer" }, Owner_DOB: { type: "string" } },
      outputs: ["Ledger", "Rates"],
      runs: ["current", "guaranteed"],
    },
  },
  cases: ["base", "bonus"],
};

const good: ReviewFileV1 = {
  reviewVersion: 1,
  document: "illustration",
  operation: "illustrate",
  sections: [
    { id: "product", label: "Product" },
    { id: "allocations", label: "Allocations", showWhen: { field: "ProductCode", notEquals: "B" } },
  ],
  inputs: [
    { field: "ProductCode", section: "product", control: "select", options: [{ value: "A", label: "Product A" }, { value: "B", label: "Product B" }] },
    { field: "Premium", section: "product", control: "number", min: 1, step: 1000, unit: "$" },
    { field: "AllocFixed", section: "allocations", control: "number", group: "alloc", unit: "%", step: 5 },
    { field: "Alloc1", section: "allocations", control: "number", group: "alloc", unit: "%", step: 5 },
    { field: "Owner_DOB", section: "product", control: "date", showWhen: { any: [{ field: "ProductCode", in: ["A"] }, { all: [{ field: "Premium", equals: 1 }] }] } },
  ],
  groups: [{ id: "alloc", label: "Allocation", rule: { kind: "sum", equals: 100 } }],
  bases: [{ when: { field: "ProductCode", equals: "B" }, case: "bonus" }],
  defaultCase: "base",
  placeholder: {
    keepColumns: { Ledger: ["Year"], Rates: ["*"] },
    set: [{ when: { field: "ProductCode", equals: "B" }, run: "current", output: "Rates", match: { Segment: "Bonus" }, column: "Rate", value: 0.1 }],
  },
};

describe("review.ts rules (reviewProblems)", () => {
  it("accepts a complete definition", () => {
    expect(reviewProblems(good, target)).toEqual([]);
  });

  const broken = (change: (r: Record<string, any>) => void) => {
    const r = clone(good) as Record<string, any>;
    change(r);
    return reviewProblems(r, target).join("\n");
  };

  it("refuses a field that is not in the request schema, or shown twice", () => {
    expect(broken((r) => (r.inputs[1].field = "Premum"))).toMatch(/field "Premum" is not a property of the operation's request schema/);
    expect(broken((r) => r.inputs.push({ field: "Premium", section: "product", control: "number" }))).toMatch(/field Premium is shown twice/);
  });
  it("refuses a control outside the fixed set", () => {
    expect(broken((r) => (r.inputs[1].control = "slider"))).toMatch(/control "slider" must be one of select, number, toggle, date, text/);
  });
  it("refuses an unknown section or group, and a group with one member", () => {
    expect(broken((r) => (r.inputs[1].section = "people"))).toMatch(/section "people" is not declared/);
    expect(broken((r) => (r.inputs[2].group = "other"))).toMatch(/group "other" is not declared/);
    expect(broken((r) => delete r.inputs[3].group)).toMatch(/group alloc needs at least two inputs/);
    expect(broken((r) => r.sections.push({ id: "empty", label: "Empty" }))).toMatch(/section empty has no inputs/);
  });
  it("refuses a case that is not a saved case", () => {
    expect(broken((r) => (r.bases[0].case = "glwb"))).toMatch(/review.bases\[0\].case "glwb" is not a saved case/);
    expect(broken((r) => (r.defaultCase = "nope"))).toMatch(/review.defaultCase "nope" is not a saved case/);
  });
  it("refuses badly formed conditions", () => {
    expect(broken((r) => (r.sections[1].showWhen = { field: "ProductCode" }))).toMatch(/must be \{ field, equals \}/);
    expect(broken((r) => (r.sections[1].showWhen = { field: "Nope", equals: 1 }))).toMatch(/field "Nope" is not a property of the request schema/);
    expect(broken((r) => (r.sections[1].showWhen = { all: [] }))).toMatch(/must be a list of at least one condition/);
    expect(broken((r) => (r.sections[1].showWhen = { field: "ProductCode", in: [{}] }))).toMatch(/\.in must be a list/);
  });
  it("refuses options for a non-select, an option not in the enum, and a select with no options", () => {
    expect(broken((r) => (r.inputs[0].options[1].value = "C"))).toMatch(/value "C" is not in the schema's enum/);
    expect(broken((r) => (r.inputs[1].options = [{ value: 1, label: "One" }]))).toMatch(/options is only for select controls/);
    expect(broken((r) => (r.inputs[1].control = "select"))).toMatch(/a select needs options, or a schema enum for Premium/);
  });
  it("refuses min, max or step on another control, and a group member that is not a number", () => {
    expect(broken((r) => (r.inputs[4].step = 1))).toMatch(/step is only for number controls/);
    expect(broken((r) => (r.inputs[2].control = "text"))).toMatch(/a group member must be a number control/);
  });
  it("refuses placeholder rules for undeclared outputs and runs, and unknown keys", () => {
    expect(broken((r) => (r.placeholder.keepColumns.MVA = ["Year"]))).toMatch(/keepColumns: MVA is not a declared output/);
    expect(broken((r) => (r.placeholder.set[0].run = "rates"))).toMatch(/run "rates" is not a declared run/);
    expect(broken((r) => (r.placeholder.set[0].output = "Other"))).toMatch(/output "Other" is not a declared output/);
    expect(broken((r) => delete r.placeholder.set[0].column)).toMatch(/match needs a column to set/);
    expect(broken((r) => (r.extra = true))).toMatch(/unknown key "extra"/);
    expect(broken((r) => (r.reviewVersion = 2))).toMatch(/reviewVersion must be 1/);
    expect(broken((r) => (r.document = "letter"))).toMatch(/review.document "letter" is not a declared document/);
  });
  it("refuses what breaks the D2 limits the portal's readers enforce", () => {
    const long = (n: number) => "x".repeat(n);
    expect(broken((r) => (r.groups[0].id = "Alloc"))).toMatch(/review.groups\[0\].id must match/);
    expect(broken((r) => (r.sections[0].id = `p${long(100)}`))).toMatch(/review.sections\[0\].id must match .* at most 100 characters/);
    expect(broken((r) => (r.sections[0].label = long(201)))).toMatch(/review.sections\[0\].label must be at most 200 characters/);
    expect(broken((r) => (r.sections[0].description = long(2001)))).toMatch(/description must be at most 2000 characters/);
    expect(broken((r) => (r.inputs[1].help = long(2001)))).toMatch(/inputs\[1\].help must be at most 2000 characters/);
    expect(broken((r) => (r.inputs[1].unit = long(41)))).toMatch(/inputs\[1\].unit must be at most 40 characters/);
    expect(broken((r) => (r.inputs[0].options[0].label = ""))).toMatch(/options\[0\].label must be text, not empty/);
    expect(broken((r) => (r.inputs[0].options[0].label = long(201)))).toMatch(/options\[0\].label must be at most 200 characters/);
    expect(broken((r) => (r.groups[0].label = long(201)))).toMatch(/groups\[0\].label must be at most 200 characters/);
    expect(broken((r) => (r.bases = Array.from({ length: 1001 }, () => r.bases[0])))).toMatch(/review.bases must have at most 1000 entries/);
    expect(broken((r) => (r.sections[1].showWhen = { field: "ProductCode", in: Array.from({ length: 1001 }, () => "A") }))).toMatch(/\.in must have at most 1000 entries/);
    expect(broken((r) => (r.sections[1].showWhen = { any: [] }))).toMatch(/\.any must be a list of at least one condition/);
    expect(broken((r) => (r.sections[1].showWhen = { field: "ProductCode", in: [] }))).toMatch(/\.in must be a list of at least one/);
    expect(broken((r) => (r.defaultCase = "-base"))).toMatch(/review.defaultCase "-base" is not a saved case/);
    expect(broken((r) => (r.placeholder.set[0].column = long(201)))).toMatch(/set\[0\].column must be at most 200 characters/);
    expect(broken((r) => (r.placeholder.set[0].match = { "": "Bonus" }))).toMatch(/set\[0\].match has an empty column name/);
    expect(broken((r) => (r.sections[1].showWhen = { field: "", equals: "A" }))).toMatch(/showWhen.field must not be empty/);
    // Nesting: the top condition and REVIEW_LIMITS.conditionDepth levels below it.
    const nest = (levels: number): unknown => (levels === 0 ? { field: "ProductCode", equals: "A" } : { all: [nest(levels - 1)] });
    expect(broken((r) => (r.sections[1].showWhen = nest(REVIEW_LIMITS.conditionDepth)))).toBe("");
    expect(broken((r) => (r.sections[1].showWhen = nest(REVIEW_LIMITS.conditionDepth + 1)))).toMatch(/nested more than 8 levels/);
  });

  it("refuses run on a contract 1 product", () => {
    const one: ReviewTarget = { ...target, operations: { illustrate: { ...target.operations.illustrate!, runs: null } } };
    expect(reviewProblems(good, one).join("\n")).toMatch(/run is only for runtime contract 2/);
  });

  it("review.json keeps the contract's key order and drops nothing else", () => {
    const shuffled = { placeholder: good.placeholder, defaultCase: good.defaultCase, bases: good.bases, groups: good.groups, inputs: good.inputs, sections: good.sections, operation: good.operation, document: good.document, reviewVersion: 1 } as ReviewFileV1;
    const written = reviewJson(shuffled);
    expect(Object.keys(written)).toEqual(["reviewVersion", "document", "operation", "sections", "inputs", "groups", "bases", "defaultCase", "placeholder"]);
    expect(written).toEqual(good);
    expect(Object.keys(written.placeholder.set[0]!)).toEqual(["when", "run", "output", "match", "column", "value"]);
  });
});

describe("samples (reviewProblems, fillRevealedSamples)", () => {
  const withSample = (field: string, sample: unknown) => ({ ...clone(good), inputs: clone(good).inputs.map((i) => (i.field === field ? { ...i, sample } : i)) });
  it("accepts a sample that suits its control", () => {
    expect(reviewProblems(withSample("Owner_DOB", "1962-05-01"), target)).toEqual([]);
    expect(reviewProblems(withSample("ProductCode", "B"), target)).toEqual([]);
    expect(reviewProblems(withSample("Premium", 5000), target)).toEqual([]);
  });
  it("refuses a null sample, an option the select lacks, a number below min and a date that is not yyyy-mm-dd", () => {
    expect(reviewProblems(withSample("Owner_DOB", null), target).join()).toMatch(/sample must be text, a number or a boolean \(not null\)/);
    expect(reviewProblems(withSample("ProductCode", "C"), target).join()).toMatch(/"C" is not one of the select's options/);
    expect(reviewProblems(withSample("Premium", 0), target).join()).toMatch(/sample is below min/);
    expect(reviewProblems(withSample("Owner_DOB", "05/01/1962"), target).join()).toMatch(/must be a date as yyyy-mm-dd/);
  });
  it("review.json keeps the sample", () => {
    expect(reviewJson(withSample("Owner_DOB", "1962-05-01") as ReviewFileV1).inputs.find((i) => i.field === "Owner_DOB")?.sample).toBe("1962-05-01");
  });
  const review = {
    ...clone(good),
    inputs: [
      ...clone(good).inputs.filter((i) => i.field !== "Owner_DOB"),
      { field: "Owner_DOB", section: "product", control: "date", showWhen: { field: "ProductCode", equals: "A" }, sample: "1962-05-01" },
    ],
  } as ReviewFileV1;
  it("fills an input the change shows while it is empty", () => {
    expect(fillRevealedSamples(review, { ProductCode: "B" }, { ProductCode: "A" })).toEqual({ request: { ProductCode: "A", Owner_DOB: "1962-05-01" }, filled: ["Owner_DOB"] });
    expect(fillRevealedSamples(review, { ProductCode: "B" }, { ProductCode: "A", Owner_DOB: "" }).filled).toEqual(["Owner_DOB"]);
  });
  it("keeps a value already there, and never fills an input that was shown before (a value cleared on purpose stays clear)", () => {
    expect(fillRevealedSamples(review, { ProductCode: "B" }, { ProductCode: "A", Owner_DOB: "1970-01-01" }).filled).toEqual([]);
    expect(fillRevealedSamples(review, { ProductCode: "A" }, { ProductCode: "A", Owner_DOB: null }).filled).toEqual([]);
  });
});

describe("review.ts helpers (src/review-inputs.ts)", () => {
  it("selectOptions labels each value, by the map or as text", () => {
    expect(selectOptions([1, 2], { 1: "Single" })).toEqual([{ value: 1, label: "Single" }, { value: 2, label: "2" }]);
  });
  it("personInputs gives a person's four inputs with showWhen, samples and the gender options", () => {
    const genders = selectOptions(["Male", "Female"]);
    const inputs = personInputs("Owner", { section: "people", label: "Owner", genders, showWhen: fieldIn("Owner_Type", ["Individual"]), alwaysShown: ["FirstName", "LastName"], samples: { DOB: "1962-05-01" } });
    expect(inputs).toEqual([
      { field: "Owner_FirstName", section: "people", control: "text", label: "Owner first name" },
      { field: "Owner_LastName", section: "people", control: "text", label: "Owner last name" },
      { field: "Owner_DOB", section: "people", control: "date", label: "Owner date of birth", sample: "1962-05-01", showWhen: { field: "Owner_Type", in: ["Individual"] } },
      { field: "Owner_Gender", section: "people", control: "select", label: "Owner gender", options: genders, showWhen: { field: "Owner_Type", in: ["Individual"] } },
    ]);
  });
});

describe("element IDs (reviewElementProblems)", () => {
  it("accepts distinct IDs of the pattern; refuses a repeat or a bad ID", () => {
    expect(reviewElementProblems([{ id: "values.ledger.row.7", page: 3 }, { id: "cover.selection.5", page: 1 }])).toEqual([]);
    expect(reviewElementProblems([{ id: "a.b", page: 1 }, { id: "a.b", page: 2 }])).toEqual(["element ID a.b is used twice in one render (pages 1 and 2)"]);
    expect(reviewElementProblems([{ id: "Cover.Title", page: 1 }])[0]).toMatch(/is not lower-case/);
  });
});

describe("the em dash in the fonts (blankFontProblems)", () => {
  it("refuses a document without fonts", () => {
    expect(blankFontProblems([{ path: "documents/illustration/main.typ", bytes: new Uint8Array() }], "illustration")).toEqual(["documents/illustration/ has no font files"]);
  });
});

/* ---------- builds of temporary copies ---------- */

const copies: string[] = [];
afterAll(() => {
  for (const c of copies) rmSync(c, { recursive: true, force: true });
});

function copyOf(sample: "one" | "runs") {
  const root = projectCopy(sample === "one" ? oneRoot : runsRoot);
  copies.push(root);
  const key = sample === "one" ? oneKey : runsKey;
  return { root, key, productDir: join(root, "products", key) };
}

const oneReview: ReviewFileV1 = {
  reviewVersion: 1,
  document: "illustration",
  operation: "illustrate",
  sections: [{ id: "contract", label: "Contract" }],
  inputs: [
    { field: "Premium", section: "contract", control: "number", unit: "$" },
    { field: "Years", section: "contract", control: "number" },
  ],
  bases: [],
  defaultCase: "basic",
  placeholder: { keepColumns: { Ledger: ["Year"] }, set: [] },
};

describe("review.ts in a build", () => {
  it("review.ts exports only review", async () => {
    const { productDir } = copyOf("one");
    writeFileSync(join(productDir, "review.ts"), `export const review = {};\nexport const other = 1;\n`);
    await expect(loadReviewExport(productDir)).rejects.toThrow("review.ts must export only review; it also exports other");
    expect(await loadReviewExport(oneDir)).toBeNull();
  });

  it("the build refuses a logic.mjs that reaches review.ts", async () => {
    const { productDir } = copyOf("one");
    writeFileSync(join(productDir, "review.ts"), `export const review = { reviewVersion: 1 };\n`);
    writeFileSync(join(productDir, "logic.ts"), `import { review } from "./review.ts";\nexport default { runtimeContract: 1, contractVersion: "1.0", operations: { illustrate: { prepare: () => ({ ok: true, inputs: { v: review.reviewVersion } }), shape: () => ({ modelVersion: "1" }) } } };\n`);
    await expect(bundleLogic(productDir)).rejects.toThrow(/review\.ts is build-time data for the PDF design review/);
  });

  it("the build refuses a review that names a document the product does not declare", async () => {
    const { root, key, productDir } = copyOf("one");
    writeFileSync(join(productDir, "review.ts"), `export const review = ${JSON.stringify(oneReview)};\n`);
    await expect(buildRelease({ repoRoot: root, productKey: key, outRoot: join(root, "out"), sourceRepository: "o/r", sourceCommit: COMMIT })).rejects.toThrow(
      /review\.ts breaks the review rules:\nreview\.document "illustration" is not a declared document \(none\)/,
    );
  });

  it("design mode runs on every saved case: contract 1", async () => {
    const logic = await loadSourceLogic(oneRoot, oneKey);
    const models = designModelsFor(oneProduct, logic, oneReview, oneDir, ["basic"]);
    const model = models[0]!.model as Record<string, any>;
    expect(model.document.designPreview).toBe(true);
    expect(model.rate.display).toBe("—");
    expect(model.ledger[0].year.display).not.toBe("—");
    expect(model.ledger[0].accountValue).toMatchObject({ value: 0, display: "—" });
    expect(model.premium.display).toMatch(/^\$/);
  });

  it("design mode runs on every saved case: contract 2, with a rule for one run", async () => {
    const logic = runsLogic;
    const review = {
      ...oneReview,
      bases: [],
      defaultCase: "small",
      placeholder: { keepColumns: { Ledger: ["Year"] }, set: [{ run: "rates", output: "Rates", match: {}, column: "Rate", value: 0.04 }] },
    } as ReviewFileV1;
    expect(reviewProblems(review, { ...reviewTargetOf(runsProduct, ["large", "small"]), documents: ["illustration"] })).toEqual([]);
    const models = designModelsFor(runsProduct, logic, review, runsDir, ["large", "small"]);
    // Each case on its own answers, and "large" also on its base case's
    // (defaultCase small), as the review tool renders it.
    expect(models.map((m) => `${m.name} on ${m.base}`)).toEqual(["large on large", "large on small", "small on small"]);
    const model = models[2]!.model as Record<string, any>;
    expect(model.document).toEqual({ designPreview: true });
    expect(model.rows[0].current).toMatchObject({ value: 0, display: "—" });
    expect(model.rows[2].year.value).toBe(3);
  });

  it("design mode fails a model without document.designPreview", async () => {
    const logic = (await loadSourceLogic(oneRoot, oneKey)) as Logic;
    const op = logic.operations.illustrate!;
    const plain: Logic = { ...logic, operations: { illustrate: { prepare: op.prepare, shape: (o, r, c) => op.shape(o, r, { ...c, workbookVersion: "0.1.0" }) } } };
    expect(() => designModelsFor(oneProduct, plain, oneReview, oneDir, ["basic"])).toThrow(/Design mode, case basic: the model fails its checks:\ndocument\.designPreview must be true/);
  });

  it("design mode reports a placeholder rule that does not apply", async () => {
    const logic = await loadSourceLogic(oneRoot, oneKey);
    const review = { ...oneReview, placeholder: { keepColumns: {}, set: [{ output: "Ledger", match: { Year: 99 }, column: "Value", value: 1 }] } } as ReviewFileV1;
    expect(() => designModelsFor(oneProduct, logic, review, oneDir, ["basic"])).toThrow("Design mode, case basic: placeholder: no row of Ledger matches");
  });

  it("design mode refuses a workbook figure that prints, and a value built from one (the trace)", async () => {
    const logic = (await loadSourceLogic(oneRoot, oneKey)) as Logic;
    const op = logic.operations.illustrate!;
    const withModel = (change: (m: Record<string, any>, outputs: Record<string, any>) => void): Logic => ({
      ...logic,
      operations: {
        illustrate: {
          prepare: op.prepare,
          shape: (o, r, c) => {
            const m = op.shape(o, r, c) as Model & Record<string, any>;
            change(m, o as Record<string, any>);
            return m;
          },
        },
      },
    });
    // The rate read from the workbook and printed as it is.
    const shown = withModel((m, o) => (m.rate = { value: o.Rate, display: String(o.Rate), source: { kind: "output", ref: "Rate" } }));
    expect(() => designModelsFor(oneProduct, shown, oneReview, oneDir, ["basic"])).toThrow(/\$\.rate prints "0", read from the workbook \(Rate\); in design mode it must be blank/);
    // A text built from the workbook's Ledger values: not a Num, so only the trace finds it.
    const text = withModel((m, o) => (m.document.note = `Ends at ${o.Ledger.at(-1).Value}`));
    expect(() => designModelsFor(oneProduct, text, oneReview, oneDir, ["basic"])).toThrow(/\$\.document\.note is "Ends at 0", "Ends at 7" when the blanked numbers change/);
    // A page that branches on a blanked value.
    const branch = withModel((m, o) => (m.document.showRate = o.Rate > 0));
    expect(() => designModelsFor(oneProduct, branch, oneReview, oneDir, ["basic"])).toThrow(/\$\.document\.showRate is false, true when the blanked numbers change: it follows a workbook figure/);
  });

  it("design mode refuses years and ages that differ from the real answer's (the structure check)", async () => {
    const logic = (await loadSourceLogic(oneRoot, oneKey)) as Logic;
    const op = logic.operations.illustrate!;
    const shifted: Logic = {
      ...logic,
      operations: {
        illustrate: {
          prepare: op.prepare,
          shape: (o, r, c) => {
            const m = op.shape(o, r, c) as Model & Record<string, any>;
            if (c.workbookVersion === "design") m.ledger[0].year = { ...m.ledger[0].year, value: 99, display: "99" };
            return m;
          },
        },
      },
    };
    expect(() => designModelsFor(oneProduct, shifted, oneReview, oneDir, ["basic"])).toThrow(/\$\.ledger\[0\]\.year: the real answer prints "1" \(Ledger\[0\]\.Year\); design mode prints "99"/);
  });

  it("keeps a column only in its own output, and a whole output with \"*\" (keptRef)", () => {
    const review = { ...oneReview, placeholder: { keepColumns: { Ledger: ["Age"], Rate: ["*"] }, set: [] } } as ReviewFileV1;
    expect(outputOfRef("current:Ledger[3].Age")).toBe("Ledger");
    expect(outputOfRef("Rate")).toBe("Rate");
    expect(outputOfRef("Rates.Bonus.Rate")).toBe("Rates");
    expect(keptRef(review, "Ledger[3].Age")).toBe(true);
    expect(keptRef(review, "current:Ledger[3].Age")).toBe(true);
    // A same-named column in another output is not kept.
    expect(keptRef(review, "Other[0].Age")).toBe(false);
    // "*" keeps a scalar output and every column of a table.
    expect(keptRef(review, "Rate")).toBe(true);
    expect(keptRef(review, "guaranteed:Rate")).toBe(true);
    expect(keptRef(review, "Ledger[0].Value")).toBe(false);
  });

  it("needs every review input in every base case's request (baseFieldProblems)", () => {
    expect(baseFieldProblems(oneProduct, oneReview, oneDir)).toEqual([]);
    const extra = { ...oneReview, inputs: [...oneReview.inputs, { field: "NotInTheCase", section: oneReview.inputs[0]!.section, control: "number" }] } as ReviewFileV1;
    expect(baseFieldProblems(oneProduct, extra, oneDir)).toEqual([`fixtures/${oneReview.defaultCase}.json's request has no NotInTheCase (give each a value, or null)`]);
  });

  it("checks keepColumns against the saved cases (keepColumnProblems)", () => {
    expect(keepColumnProblems(oneReview, oneProduct, oneDir, ["basic"])).toEqual({ errors: [], warnings: [] });
    const misspelt = { ...oneReview, placeholder: { keepColumns: { Ledger: ["Year", "Yaer"] }, set: [] } } as ReviewFileV1;
    expect(keepColumnProblems(misspelt, oneProduct, oneDir, ["basic"]).errors).toEqual(['keepColumns.Ledger: no saved case\'s Ledger has a "Yaer" key']);
    const absent = { ...oneReview, placeholder: { keepColumns: { Other: ["Year"] }, set: [] } } as ReviewFileV1;
    expect(keepColumnProblems(absent, oneProduct, oneDir, ["basic"]).warnings).toEqual(["keepColumns.Other: no saved case has the output Other, so its kept keys cannot be checked"]);
    const runs = { ...oneReview, placeholder: { keepColumns: { Ledger: ["Year", "Nope"] }, set: [] } } as ReviewFileV1;
    expect(keepColumnProblems(runs, runsProduct, runsDir, ["large", "small"]).errors).toEqual(['keepColumns.Ledger: no saved case\'s Ledger has a "Nope" key']);
  });
});

describe("review.json in a built release (sample-document)", () => {
  it("is listed in the files, part of the release ID, and checked by verify-release against the release itself", async () => {
    const out = mkdtempSync(join(tmpdir(), "illustrations-review-release-"));
    copies.push(out);
    const built = await buildRelease({ repoRoot: sampleRoot, productKey: sampleKey, outRoot: out, sourceRepository: "o/r", sourceCommit: COMMIT });
    const entry = built.manifest.files.find((f) => f.path === "review.json");
    expect(entry?.contentType).toBe("application/json");
    const written = JSON.parse(readFileSync(join(built.dir, "review.json"), "utf8")) as ReviewFileV1;
    expect(written).toEqual(built.review);
    expect(built.designModels.filter((m) => m.base === m.name).map((m) => m.name)).toEqual(built.manifest.files.filter((f) => /^fixtures\/[^.]+\.json$/.test(f.path) && f.path !== "fixtures/context.json").map((f) => f.path.slice(9, -5)).sort());
    expect(verifyReleaseDir(built.dir)).toEqual([]);
    const contract = JSON.parse(readFileSync(join(built.dir, "contract.json"), "utf8"));
    const target = reviewTargetOfRelease(built.manifest, contract);
    expect(reviewProblems(written, target)).toEqual([]);
    expect(reviewProblems({ ...written, defaultCase: "missing" }, target).join("\n")).toMatch(/review.defaultCase "missing" is not a saved case shipped in the release/);
    expect(reviewProblems({ ...written, inputs: [...written.inputs, { field: "NotAField", section: written.sections[0]!.id, control: "text" }] }, target).join("\n")).toMatch(/field "NotAField" is not a property/);
  });
});
