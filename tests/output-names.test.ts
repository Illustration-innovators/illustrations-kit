/* What the JSON answer returns: the model's document key, and the optional
   rename table in a product's response.ts (src/output-names.ts), written as
   outputNames in release.json and contract.json. Non-empty tables are
   tried on the small made-up samples only (sample-one, contract 1;
   sample-runs, contract 2), in temporary copies. */

import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { documentKeyProblems } from "../src/checks.ts";
import { loadOutputNames, outputNamesFor, savedCaseWarning, tableProblems } from "../src/output-names.ts";
import { canonicalManifest, parseCanonicalReleaseJson } from "../src/publish.ts";
import { buildRelease, bundleLogic, checkModel, responseFileReached, checkProduct, declarationMismatches, manifestVersionProblems, verifyReleaseDir, type BuiltRelease, type ReleaseManifest1 } from "../src/release.ts";
import { clone, projectCopy } from "./helpers.ts";
import { oneDir, oneKey, oneProduct, oneRoot, runsDir, runsKey, runsProduct, runsRoot, sampleDir } from "./sample-product.ts";

const COMMIT = "a".repeat(40);

/* ---------- temporary copies of a sample ---------- */

const copies: string[] = [];
afterAll(() => {
  for (const c of copies) rmSync(c, { recursive: true, force: true });
});

/** A copy of a sample's repository, with response.ts written when text is
 *  given. */
function copyWith(sample: "one" | "runs", responseText?: string) {
  const root = projectCopy(sample === "one" ? oneRoot : runsRoot);
  copies.push(root);
  const key = sample === "one" ? oneKey : runsKey;
  const productDir = join(root, "products", key);
  if (responseText !== undefined) writeFileSync(join(productDir, "response.ts"), responseText);
  return { root, key, productDir };
}

const responseTs = (table: unknown) => `export const outputNames = ${JSON.stringify(table)};\n`;

async function buildCopy(sample: "one" | "runs", responseText?: string): Promise<BuiltRelease> {
  const { root, key } = copyWith(sample, responseText);
  return buildRelease({ repoRoot: root, productKey: key, outRoot: join(root, "out"), sourceRepository: "a/b", sourceCommit: COMMIT });
}

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8")) as any;

/* ---------- the document key ---------- */

describe("the model's document key", () => {
  it("may be left out or be an object", () => {
    expect(documentKeyProblems({ modelVersion: "1" })).toStrictEqual([]);
    expect(documentKeyProblems({ modelVersion: "1", document: {} })).toStrictEqual([]);
    expect(documentKeyProblems({ modelVersion: "1", document: { footer: "text" } })).toStrictEqual([]);
  });

  it.each([["text", "a footer"], ["a list", []], ["null", null], ["true", true]])("is refused as %s", (_what, value) => {
    expect(documentKeyProblems({ modelVersion: "1", document: value })).toStrictEqual([
      { path: "$.document", message: "a model's top-level document key holds page-only content and must be an object" },
    ]);
    expect(checkModel(oneProduct, "illustrate", { modelVersion: "1", document: value }).map((p) => p.path)).toContain("$.document");
  });

  it("is checked on every saved case by the build", async () => {
    const { root, key, productDir } = copyWith("one");
    const logic = join(productDir, "logic.ts");
    writeFileSync(logic, readFileSync(logic, "utf8").replace('document: { footer: "Sample Fixed Annuity. Made up for the kit\'s tests." }', 'document: "Sample Fixed Annuity"'));
    await expect(buildRelease({ repoRoot: root, productKey: key, outRoot: join(root, "out"), sourceRepository: "a/b", sourceCommit: null })).rejects.toThrow(
      /Case basic: \$\.document: a model's top-level document key holds page-only content and must be an object/,
    );
  });
});

/* ---------- an empty table ---------- */

describe("an empty rename table", () => {
  it("writes nothing and leaves the release ID unchanged (contract 1)", async () => {
    const without = await buildCopy("one");
    const empty = await buildCopy("one", "/* No renames. */\nexport const outputNames = {};\n");
    expect(empty.manifest.releaseId).toBe(without.manifest.releaseId);
    expect(readFileSync(join(empty.dir, "release.json"), "utf8")).toBe(readFileSync(join(without.dir, "release.json"), "utf8"));
    expect(readFileSync(join(empty.dir, "contract.json"), "utf8")).toBe(readFileSync(join(without.dir, "contract.json"), "utf8"));
    expect(Object.keys(empty.manifest.operations.illustrate!)).toStrictEqual(["workbook"]);
    expect(Object.keys(readJson(join(empty.dir, "contract.json")).operations.illustrate)).toStrictEqual(["workbook", "request", "model"]);
  });

  it("writes nothing and leaves the release ID unchanged (contract 2)", async () => {
    const without = await buildCopy("runs");
    const empty = await buildCopy("runs", "export const outputNames = {};\n");
    expect(empty.manifest.releaseId).toBe(without.manifest.releaseId);
    expect(readFileSync(join(empty.dir, "release.json"), "utf8")).toBe(readFileSync(join(without.dir, "release.json"), "utf8"));
    expect(JSON.stringify(empty.manifest)).not.toContain("outputNames");
  });

  it("is read from a product's response.ts, and from one with no response.ts", async () => {
    expect(await loadOutputNames(sampleDir)).toStrictEqual({});
    expect(await loadOutputNames(oneDir)).toStrictEqual({});
  });
});

/* ---------- non-empty tables ---------- */

describe("a contract 1 rename table", () => {
  let built: BuiltRelease;
  let plain: BuiltRelease;
  beforeAll(async () => {
    plain = await buildCopy("one");
    // Written out of order on purpose: the kit sorts the keys.
    built = await buildCopy("one", responseTs({ Rate: "guaranteedRate", "Ledger.Value": "accountValue", Ledger: "ledger" }));
  });

  it("is written as outputNames next to workbook on the operation, keys sorted", () => {
    expect(built.manifest.operations).toStrictEqual({
      illustrate: {
        workbook: { inputs: ["Premium", "Years"], outputs: ["Ledger", "Rate"] },
        outputNames: { Ledger: "ledger", "Ledger.Value": "accountValue", Rate: "guaranteedRate" },
      },
    });
    const text = readFileSync(join(built.dir, "release.json"), "utf8");
    expect(Object.keys(JSON.parse(text).operations.illustrate.outputNames)).toStrictEqual(["Ledger", "Ledger.Value", "Rate"]);
    const contract = readJson(join(built.dir, "contract.json"));
    expect(Object.keys(contract.operations.illustrate)).toStrictEqual(["workbook", "outputNames", "request", "model"]);
    expect(contract.operations.illustrate.outputNames).toStrictEqual((built.manifest as ReleaseManifest1).operations.illustrate!.outputNames);
  });

  it("changes the release ID through contract.json only", () => {
    expect(built.manifest.releaseId).not.toBe(plain.manifest.releaseId);
    const changed = built.manifest.files.filter((f) => plain.manifest.files.find((p) => p.path === f.path)?.sha256 !== f.sha256).map((f) => f.path);
    expect(changed).toStrictEqual(["contract.json"]);
  });

  it("verifies, and the publisher reads it as canonical", () => {
    expect(verifyReleaseDir(built.dir)).toStrictEqual([]);
    const text = readFileSync(join(built.dir, "release.json"), "utf8");
    expect(parseCanonicalReleaseJson(text)).toStrictEqual(built.manifest);
  });

  it("is refused by the folder check when release.json and contract.json disagree on it", () => {
    const dir = mkdtempSync(join(tmpdir(), "illustrations-names-verify-"));
    copies.push(dir);
    const target = join(dir, built.manifest.releaseId);
    cpSync(built.dir, target, { recursive: true });
    const path = join(target, "release.json");
    const m = readJson(path);
    m.operations.illustrate.outputNames.Rate = "rate";
    writeFileSync(path, `${JSON.stringify(m, null, 2)}\n`);
    expect(verifyReleaseDir(target)).toStrictEqual(["release.json and contract.json differ in operations.illustrate.outputNames"]);
    delete m.operations.illustrate.outputNames;
    writeFileSync(path, `${JSON.stringify(m, null, 2)}\n`);
    expect(verifyReleaseDir(target)).toStrictEqual(["contract.json has operations.illustrate.outputNames and release.json does not"]);
  });

  it("is refused in release.json when contract.json lacks it", () => {
    const contract = readJson(join(built.dir, "contract.json"));
    delete contract.operations.illustrate.outputNames;
    expect(declarationMismatches(built.manifest, contract)).toStrictEqual(["contract.json has no operations.illustrate.outputNames"]);
  });
});

describe("a contract 2 rename table", () => {
  let built: BuiltRelease;
  beforeAll(async () => {
    built = await buildCopy("runs", responseTs({ values: { "Ledger.Value": "amount", Ledger: "ledger" }, rates: { "Rates.Rate": "currentRate" } }));
  });

  it("is written as outputNames next to workbook on each service, keys sorted", () => {
    expect(built.manifest.schemaVersion).toBe(2);
    if (built.manifest.schemaVersion !== 2) return;
    expect(built.manifest.services).toStrictEqual({
      values: {
        label: "Contract values",
        workbook: { inputs: ["Premium", "Years", "Scenario"], outputs: ["Ledger"] },
        outputNames: { Ledger: "ledger", "Ledger.Value": "amount" },
      },
      rates: { label: "Rates", workbook: { inputs: ["Years"], outputs: ["Rates"] }, outputNames: { "Rates.Rate": "currentRate" } },
    });
    expect(Object.keys(built.manifest.services.values!)).toStrictEqual(["label", "workbook", "outputNames"]);
    expect(readJson(join(built.dir, "contract.json")).services).toStrictEqual(built.manifest.services);
    expect(Object.keys(built.manifest.operations.illustrate!).sort()).toStrictEqual(["runOrder", "runs"]);
  });

  it("verifies, and the publisher reads it as canonical", () => {
    expect(verifyReleaseDir(built.dir)).toStrictEqual([]);
    expect(parseCanonicalReleaseJson(readFileSync(join(built.dir, "release.json"), "utf8"))).toStrictEqual(built.manifest);
  });

  it("leaves out a service with no renames", async () => {
    const one = await buildCopy("runs", responseTs({ rates: { Rates: "accountRates" } }));
    if (one.manifest.schemaVersion !== 2) throw new Error("expected schemaVersion 2");
    expect(Object.keys(one.manifest.services.values!)).toStrictEqual(["label", "workbook"]);
    expect(one.manifest.services.rates!.outputNames).toStrictEqual({ Rates: "accountRates" });
  });

  it("is refused when release.json and contract.json disagree on it", () => {
    const contract = readJson(join(built.dir, "contract.json"));
    contract.services.values.outputNames.Ledger = "rows";
    expect(declarationMismatches(built.manifest, contract)).toStrictEqual(["release.json and contract.json differ in services"]);
  });
});

/* ---------- refusals at build time ---------- */

const problemsOne = (raw: unknown) => outputNamesFor(oneProduct, raw, oneDir).problems;
const problemsRuns = (raw: unknown) => outputNamesFor(runsProduct, raw, runsDir).problems;
const ONE = "products/sample-one/response.ts: outputNames";

describe("a contract 1 table is refused", () => {
  it.each([
    ["when it is not an object", [], `products/sample-one/response.ts: outputNames must be an object`],
    ["a key that is not a declared output", { Notes: "notes" }, `${ONE} "Notes": "Notes" is not a declared output of this workbook (Ledger, Rate)`],
    [
      "a column key that uses the new output name",
      { Ledger: "ledger", "ledger.Value": "amount" },
      `${ONE} "ledger.Value": "ledger" is not a declared output of this workbook (Ledger, Rate); a column key starts with Coherent's output name, also when that output is renamed`,
    ],
    ["an empty column", { "Ledger.": "rows" }, `${ONE} "Ledger.": the column after the dot is empty`],
    ["a new name starting with a digit", { Rate: "1rate" }, `${ONE} "Rate": the new name "1rate" must match ^[A-Za-z][A-Za-z0-9_]{0,63}$`],
    ["a new name with a space", { Rate: "the rate" }, `${ONE} "Rate": the new name "the rate" must match ^[A-Za-z][A-Za-z0-9_]{0,63}$`],
    ["a new name of 65 characters", { Rate: `r${"a".repeat(64)}` }, `${ONE} "Rate": the new name "r${"a".repeat(64)}" must match ^[A-Za-z][A-Za-z0-9_]{0,63}$`],
    ["a new name that is not text", { Rate: 5 }, `${ONE} "Rate": the new name 5 must match ^[A-Za-z][A-Za-z0-9_]{0,63}$`],
    ["an empty new name", { Rate: "" }, `${ONE} "Rate": the new name "" must match ^[A-Za-z][A-Za-z0-9_]{0,63}$`],
    ["an output given its own name", { Rate: "Rate" }, `${ONE} "Rate": the new name is the same as the name it replaces`],
    ["a column given its own name", { "Ledger.Value": "Value" }, `${ONE} "Ledger.Value": the new name is the same as the name it replaces`],
    ["two outputs given one new name", { Ledger: "values", Rate: "values" }, `${ONE} "Rate": the new name "values" is also given to "Ledger"`],
    ["a new name that is a declared output not renamed", { Ledger: "Rate" }, `${ONE} "Ledger": the new name "Rate" is a declared output that is not renamed`],
    ["two columns of one output given one new name", { "Ledger.Value": "amount", "Ledger.Year": "amount" }, `${ONE} "Ledger.Year": the new column name "amount" is also given to "Ledger.Value"`],
    ["a column no saved case has", { "Ledger.Bonus": "bonus" }, `${ONE} "Ledger.Bonus": no saved case has a column "Bonus" in the rows of Ledger`],
    ["a column of an output that has no rows", { "Rate.Value": "value" }, `${ONE} "Rate.Value": no saved case has a column "Value" in the rows of Rate`],
    ["a new column name that is another column", { "Ledger.Value": "Charge" }, `${ONE} "Ledger.Value": the new column name "Charge" is already a column of Ledger in the saved cases`],
    ["a new name that is an undeclared output Coherent sends", { Rate: "Notes" }, `${ONE} "Rate": the new name "Notes" is already an output in the saved cases' answers that the table does not rename`],
  ])("%s", (_what, raw, message) => {
    expect(problemsOne(raw)).toStrictEqual([message]);
  });

  it("with more than 200 entries", () => {
    const raw = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`Ledger.c${i}`, `n${i}`]));
    expect(problemsOne(raw)).toContain(`${ONE} has 201 entries; at most 200 are allowed`);
  });

  it("but not when two outputs swap names: the portal allows an output the table itself renames", () => {
    expect(tableProblems("t", { Ledger: "Rate", Rate: "Ledger" }, ["Ledger", "Rate"])).toStrictEqual([]);
    expect(problemsOne({ Ledger: "Rate", Rate: "Ledger" })).toStrictEqual([]);
  });

  it.each([
    ["swap", { "Ledger.Value": "Charge", "Ledger.Charge": "Value" }, ['"Ledger.Charge": the new column name "Value"', '"Ledger.Value": the new column name "Charge"']],
    ["chain", { "Ledger.Value": "Charge", "Ledger.Charge": "fee" }, ['"Ledger.Value": the new column name "Charge"']],
  ])("two columns of one output that %s names", (_what, raw, starts) => {
    const expected = starts.map(
      (start) => `${ONE} ${start} is a column this table also renames in Ledger; the portal refuses a row that already has the new name, so columns cannot swap or chain names`,
    );
    expect(tableProblems(ONE, raw, ["Ledger", "Rate"]).sort()).toStrictEqual(expected.sort());
    expect(problemsOne(raw).sort()).toStrictEqual(expected.sort());
  });

  it("but a column name may be reused in another output", () => {
    expect(tableProblems("t", { "Ledger.a": "b", "Rate.b": "c" }, ["Ledger", "Rate"])).toStrictEqual([]);
  });

  it('written with a "__proto__" key, which would read as an empty table', async () => {
    const { productDir } = copyWith("one", 'export const outputNames = { __proto__: { Rate: "guaranteedRate" } };\n');
    const raw = await loadOutputNames(productDir);
    expect(Object.keys(raw as object)).toStrictEqual([]);
    expect(problemsOne(raw)).toStrictEqual([
      `${ONE} must be a plain object: a "__proto__" key in an object literal sets the object's prototype instead of naming an output, so the table would read as empty`,
    ]);
  });

  it("and the build stops, naming the product's response.ts", async () => {
    const { root, key } = copyWith("one", responseTs({ Notes: "notes" }));
    await expect(buildRelease({ repoRoot: root, productKey: key, outRoot: join(root, "out"), sourceRepository: "a/b", sourceCommit: null })).rejects.toThrow(
      /products\/sample-one\/response\.ts breaks the rename rules:\nproducts\/sample-one\/response\.ts: outputNames "Notes": "Notes" is not a declared output/,
    );
  });

  it("when response.ts exports neither table", async () => {
    const { productDir } = copyWith("one", "const names = {};\nexport type Names = typeof names;\n");
    await expect(loadOutputNames(productDir)).rejects.toThrow("response.ts must export outputNames, responseData or both ({} for none)");
  });

  it("when response.ts exports a misspelt table", async () => {
    const { productDir } = copyWith("one", "export const names = {};\n");
    await expect(loadOutputNames(productDir)).rejects.toThrow("response.ts must export only outputNames and responseData; it also exports names.");
  });

  it.each([
    ["a second table", 'export const outputNames = {};\nexport const extra = { Rate: "rate" };\n', "extra"],
    ["a function", "export const outputNames = {};\nexport function rename(n: string) { return n; }\n", "rename"],
    ["a default export", "export const outputNames = {};\nexport default {};\n", "default"],
  ])("when response.ts also exports %s", async (_what, text, name) => {
    const { productDir } = copyWith("one", text);
    await expect(loadOutputNames(productDir)).rejects.toThrow(
      `response.ts must export only outputNames and responseData; it also exports ${name}. A returned value is built in the model (data.ts) and listed in responseData`,
    );
  });

  it("but a type-only import is allowed: it leaves no export", async () => {
    const { productDir } = copyWith("one", 'import type { OutputNames } from "@illustrata/illustrations-kit/types";\nexport const outputNames: OutputNames = {};\n');
    expect(await loadOutputNames(productDir)).toStrictEqual({});
  });
});

describe("a contract 2 table is refused", () => {
  const RUNS = "products/sample-runs/response.ts: outputNames";
  it.each([
    ["a service that is not declared", { contract: { Ledger: "ledger" } }, `${RUNS}.contract: "contract" is not a declared service (values, rates); a contract 2 table is keyed by service`],
    ["a service table that is not an object", { values: "ledger" }, `${RUNS}.values must be an object of names`],
    ["an empty service table", { values: {} }, `${RUNS}.values must not be empty (leave it out when nothing is renamed)`],
    ["an output of another service", { values: { Rates: "rates" } }, `${RUNS}.values "Rates": "Rates" is not a declared output of this workbook (Ledger)`],
    ["a column no saved answer of the service has", { rates: { "Rates.Cap": "cap" } }, `${RUNS}.rates "Rates.Cap": no saved case has a column "Cap" in the rows of Rates`],
    ["a new column name that is another column", { values: { "Ledger.Value": "Year" } }, `${RUNS}.values "Ledger.Value": the new column name "Year" is already a column of Ledger in the saved cases`],
  ])("%s", (_what, raw, message) => {
    expect(problemsRuns(raw)).toStrictEqual([message]);
  });

  it.each([
    ["swap", { values: { "Ledger.Value": "Year", "Ledger.Year": "Value" } }, 2],
    ["chain", { values: { "Ledger.Value": "Year", "Ledger.Year": "year" } }, 1],
  ])("two columns of one output that %s names", (_what, raw, count) => {
    const found = problemsRuns(raw).filter((p) => p.includes("is a column this table also renames in Ledger"));
    expect(found).toHaveLength(count);
  });

  it('a service table written with a "__proto__" key', () => {
    const raw = { values: JSON.parse("{}") };
    Object.setPrototypeOf(raw.values, { Ledger: "ledger" });
    expect(problemsRuns(raw)).toStrictEqual([
      `${RUNS}.values must be a plain object: a "__proto__" key in an object literal sets the object's prototype instead of naming an output, so the table would read as empty`,
    ]);
    const outer = Object.create({ values: { Ledger: "ledger" } });
    expect(problemsRuns(outer)).toStrictEqual([
      `${RUNS} must be a plain object: a "__proto__" key in an object literal sets the object's prototype instead of naming an output, so the table would read as empty`,
    ]);
  });

  it("a one-call table on a several-call product: its keys are not services", () => {
    expect(problemsRuns({ Ledger: "ledger" })).toStrictEqual([`${RUNS}.Ledger: "Ledger" is not a declared service (values, rates); a contract 2 table is keyed by service`]);
  });
});

/* ---------- saved cases that look trimmed ---------- */

describe("the build warns when no saved case holds an output beyond the declared ones", () => {
  it("contract 1: the saved case holds an undeclared output, so no warning", () => {
    expect(outputNamesFor(oneProduct, { Rate: "guaranteedRate" }, oneDir).warnings).toStrictEqual([]);
  });

  it("contract 1: a trimmed saved case warns, and the build still succeeds", async () => {
    const { root, key, productDir } = copyWith("one", responseTs({ Rate: "guaranteedRate" }));
    const path = join(productDir, "fixtures", "basic.json");
    const c = readJson(path);
    delete c.outputs.Notes;
    writeFileSync(path, `${JSON.stringify(c, null, 2)}\n`);
    const built = await buildRelease({ repoRoot: root, productKey: key, outRoot: join(root, "out"), sourceRepository: "a/b", sourceCommit: null });
    expect(built.warnings).toStrictEqual([
      `${ONE}: no saved case holds an output beyond the declared ones (Ledger, Rate). The portal returns every output Coherent sends and refuses a request whose answer already has a new name; the build can check the names only against what the saved cases hold. Keep Coherent's full outputs in the saved cases, untrimmed (the kit's docs/WORKING.md, "Add or replace a saved case").`,
    ]);
    expect(verifyReleaseDir(built.dir)).toStrictEqual([]);
  });

  it("contract 1: no warning for an empty table", async () => {
    expect((await buildCopy("one")).warnings).toStrictEqual([]);
    expect(outputNamesFor(oneProduct, {}, oneDir).warnings).toStrictEqual([]);
  });

  it("contract 2: one warning per service with a table whose saved answers hold only declared outputs", () => {
    const { warnings } = outputNamesFor(runsProduct, { values: { Ledger: "ledger" } }, runsDir);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^products\/sample-runs\/response\.ts: outputNames\.values: no saved case holds an output beyond the declared ones \(Ledger\)\./);
  });

  it("savedCaseWarning looks at every case", () => {
    expect(savedCaseWarning("t", ["A"], [{ A: 1 }, { A: 1, B: 2 }])).toBeNull();
    expect(savedCaseWarning("t", ["A"], [{ A: 1 }, { A: 2 }])).toMatch(/^t: no saved case holds an output beyond the declared ones \(A\)/);
    expect(savedCaseWarning("t", ["A"], [])).toMatch(/^t: no saved case/);
  });
});

/* ---------- response.ts stays out of logic.mjs ---------- */

describe("response.ts", () => {
  it("is refused in logic.mjs when the mapping code imports it", async () => {
    const { productDir } = copyWith("one", responseTs({ Rate: "guaranteedRate" }));
    const logic = join(productDir, "logic.ts");
    writeFileSync(logic, `import { outputNames } from "./response.ts";\nexport const names = outputNames;\n${readFileSync(logic, "utf8")}`);
    await expect(bundleLogic(productDir)).rejects.toThrow(
      "products/sample-one/response.ts is build-time data for the JSON answer (names and returned values); logic.ts and what it imports (data.ts, cv-outputs.ts, ...) must not import it",
    );
  });

  it("is refused when imported with other letter case", async () => {
    // The file is named Response.ts, so the import resolves on a
    // case-sensitive file system too; on macOS it would also resolve to a
    // file named response.ts. Either way the bundled input is refused.
    const { productDir } = copyWith("one");
    writeFileSync(join(productDir, "Response.ts"), responseTs({ Rate: "guaranteedRate" }));
    const logic = join(productDir, "logic.ts");
    writeFileSync(logic, `import { outputNames } from "./Response.ts";\nexport const names = outputNames;\n${readFileSync(logic, "utf8")}`);
    await expect(bundleLogic(productDir)).rejects.toThrow(
      "products/sample-one/response.ts is build-time data for the JSON answer (names and returned values); logic.ts and what it imports (data.ts, cv-outputs.ts, ...) must not import it (reached as products/sample-one/Response.ts)",
    );
  });

  it("is refused when reached through a link to it", async () => {
    const { root, productDir } = copyWith("one", responseTs({ Rate: "guaranteedRate" }));
    symlinkSync(join(productDir, "response.ts"), join(productDir, "names.ts"));
    expect(responseFileReached(root, productDir, ["products/sample-one/logic.ts", "products/sample-one/names.ts"])).toBe("products/sample-one/names.ts");
    expect(responseFileReached(root, productDir, ["products/sample-one/logic.ts", "products/sample-one/RESPONSE.TS"])).toBe("products/sample-one/RESPONSE.TS");
    expect(responseFileReached(root, productDir, ["products/sample-one/logic.ts", "products/other/response.ts"])).toBeNull();
  });

  it("is not in either sample's logic.mjs when it is only beside it", async () => {
    const { productDir } = copyWith("one", responseTs({ Rate: "guaranteedRate" }));
    expect(await bundleLogic(productDir)).not.toContain("guaranteedRate");
  });
});

/* ---------- refusals in a built release.json ---------- */

describe("outputNames in release.json is refused by the folder check and the publisher", () => {
  let one: BuiltRelease;
  let runs: BuiltRelease;
  beforeAll(async () => {
    one = await buildCopy("one", responseTs({ Ledger: "ledger", "Ledger.Value": "accountValue" }));
    runs = await buildCopy("runs", responseTs({ values: { Ledger: "ledger" } }));
  });

  const check1 = (change: (op: any) => void) => {
    const m = clone(one.manifest) as any;
    change(m.operations.illustrate);
    return m;
  };

  it.each([
    ["empty", (op: any) => (op.outputNames = {}), "release.json: operation illustrate: outputNames must not be empty (leave it out when nothing is renamed)"],
    ["not an object", (op: any) => (op.outputNames = ["Ledger"]), "release.json: operation illustrate: outputNames must be an object of names"],
    ["naming an undeclared output", (op: any) => (op.outputNames = { Notes: "notes" }), 'release.json: operation illustrate: outputNames "Notes": "Notes" is not a declared output of this workbook (Ledger, Rate)'],
    ["with a bad new name", (op: any) => (op.outputNames = { Ledger: "a-b" }), 'release.json: operation illustrate: outputNames "Ledger": the new name "a-b" must match ^[A-Za-z][A-Za-z0-9_]{0,63}$'],
    [
      "with two columns swapping names",
      (op: any) => (op.outputNames = { "Ledger.Charge": "Value", "Ledger.Value": "Charge" }),
      'release.json: operation illustrate: outputNames "Ledger.Charge": the new column name "Value" is a column this table also renames in Ledger; the portal refuses a row that already has the new name, so columns cannot swap or chain names',
      'release.json: operation illustrate: outputNames "Ledger.Value": the new column name "Charge" is a column this table also renames in Ledger; the portal refuses a row that already has the new name, so columns cannot swap or chain names',
    ],
    ["with its keys out of order", (op: any) => (op.outputNames = { "Ledger.Value": "accountValue", Ledger: "ledger" }), "release.json: operation illustrate: outputNames keys must be in sorted order"],
    [
      "before workbook",
      (op: any) => {
        const workbook = op.workbook;
        delete op.workbook;
        op.workbook = workbook;
      },
      "release.json: operation illustrate must have exactly workbook, then outputNames when the release renames outputs, then responseData when it returns model values (schemaVersion 1)",
    ],
    ["beside another key", (op: any) => (op.names = {}), "release.json: operation illustrate must have exactly workbook, then outputNames when the release renames outputs, then responseData when it returns model values (schemaVersion 1)"],
  ])("schemaVersion 1: %s", (_what, change, message, ...more: string[]) => {
    expect(manifestVersionProblems(one.manifest)).toStrictEqual([]);
    const m = check1(change);
    expect(manifestVersionProblems(m)).toStrictEqual([message, ...more]);
    expect(() => canonicalManifest(m)).toThrow(message);
  });

  it.each([
    ["empty", (s: any) => (s.outputNames = {}), "release.json: service values: outputNames must not be empty (leave it out when nothing is renamed)"],
    ["naming another service's output", (s: any) => (s.outputNames = { Rates: "rates" }), 'release.json: service values: outputNames "Rates": "Rates" is not a declared output of this workbook (Ledger)'],
    ["giving one new name twice", (s: any) => (s.outputNames = { "Ledger.Value": "x", "Ledger.Year": "x" }), 'release.json: service values: outputNames "Ledger.Year": the new column name "x" is also given to "Ledger.Value"'],
    [
      "chaining two columns' names",
      (s: any) => (s.outputNames = { "Ledger.Value": "Year", "Ledger.Year": "year" }),
      'release.json: service values: outputNames "Ledger.Value": the new column name "Year" is a column this table also renames in Ledger; the portal refuses a row that already has the new name, so columns cannot swap or chain names',
    ],
  ])("schemaVersion 2: %s", (_what, change, message) => {
    expect(manifestVersionProblems(runs.manifest)).toStrictEqual([]);
    const m = clone(runs.manifest) as any;
    change(m.services.values);
    expect(manifestVersionProblems(m)).toStrictEqual([message]);
    expect(() => canonicalManifest(m)).toThrow(message);
  });

  it("schemaVersion 2: outputNames on an operation", () => {
    const m = clone(runs.manifest) as any;
    m.operations.illustrate.outputNames = { Ledger: "ledger" };
    expect(manifestVersionProblems(m)).toContain("release.json: operation illustrate must have exactly runs and runOrder, then responseData when the release returns model values (schemaVersion 2)");
  });

  it("is not a key product.ts may declare on a service: the table lives in response.ts", () => {
    const p = clone(runsProduct) as any;
    p.services.values.outputNames = { Ledger: "ledger" };
    expect(checkProduct(p)).toStrictEqual(['service values has an unknown key "outputNames"']);
  });
});
