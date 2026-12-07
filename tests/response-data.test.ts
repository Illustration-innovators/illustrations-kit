/* The model values the JSON answer returns: responseData in a product's
   response.ts (src/response-data.ts), written as responseData on each
   operation in release.json and contract.json. Non-empty tables are tried
   on the small made-up samples only (sample-one, contract 1; sample-runs,
   contract 2), in temporary copies. */

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadResponseExports } from "../src/output-names.ts";
import { canonicalManifest, parseCanonicalReleaseJson } from "../src/publish.ts";
import { buildRelease, bundleLogic, checkProduct, declarationMismatches, manifestVersionProblems, verifyReleaseDir, type BuiltRelease } from "../src/release.ts";
import { loadResponseData, parsePath, responseDataFor, responseDataProblems, savedCaseModelProblems, unresolvedAt } from "../src/response-data.ts";
import { clone, projectCopy } from "./helpers.ts";
import { oneKey, oneProduct, oneRoot, runsKey, runsProduct, runsRoot, sampleDir } from "./sample-product.ts";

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

const responseTs = (table: unknown) => `export const responseData = ${JSON.stringify(table)};\n`;

const build = (root: string, key: string): Promise<BuiltRelease> =>
  buildRelease({ repoRoot: root, productKey: key, outRoot: join(root, "out"), sourceRepository: "a/b", sourceCommit: COMMIT });

async function buildCopy(sample: "one" | "runs", responseText?: string): Promise<BuiltRelease> {
  const { root, key } = copyWith(sample, responseText);
  return build(root, key);
}

const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8")) as any;

/** The saved-case models of a sample, as the build makes them. */
const modelsOf = (sample: "one" | "runs") => {
  const dir = join(oneRoot, "..", sample === "one" ? "sample-one" : "sample-runs", "products", sample === "one" ? oneKey : runsKey, "fixtures");
  return (sample === "one" ? ["basic"] : ["large", "small"]).map((name) => ({ name, model: readJson(join(dir, `${name}.model.json`)) }));
};

const ONE = "products/sample-one/response.ts: responseData";
const RUNS = "products/sample-runs/response.ts: responseData";

/* ---------- an empty table ---------- */

describe("an empty responseData table", () => {
  it("writes nothing and leaves the release ID unchanged (contract 1)", async () => {
    const without = await buildCopy("one");
    const empty = await buildCopy("one", "/* Nothing returned. */\nexport const outputNames = {};\nexport const responseData = {};\n");
    expect(empty.manifest.releaseId).toBe(without.manifest.releaseId);
    expect(readFileSync(join(empty.dir, "release.json"), "utf8")).toBe(readFileSync(join(without.dir, "release.json"), "utf8"));
    expect(readFileSync(join(empty.dir, "contract.json"), "utf8")).toBe(readFileSync(join(without.dir, "contract.json"), "utf8"));
    expect(readFileSync(join(empty.dir, "contract.json"), "utf8")).not.toContain("responseData");
  });

  it("writes nothing and leaves the release ID unchanged (contract 2)", async () => {
    const without = await buildCopy("runs");
    const empty = await buildCopy("runs", "export const responseData = {};\n");
    expect(empty.manifest.releaseId).toBe(without.manifest.releaseId);
    expect(readFileSync(join(empty.dir, "release.json"), "utf8")).toBe(readFileSync(join(without.dir, "release.json"), "utf8"));
    expect(JSON.stringify(empty.manifest)).not.toContain("responseData");
  });

  it("is read from a product's response.ts", async () => {
    expect(await loadResponseData(sampleDir)).toStrictEqual({});
  });

  it("is {} when response.ts exports only outputNames, or there is no response.ts", async () => {
    const { productDir } = copyWith("one", "export const outputNames = {};\n");
    expect(await loadResponseExports(productDir)).toStrictEqual({ outputNames: {}, responseData: {} });
    expect(await loadResponseData(copyWith("one").productDir)).toStrictEqual({});
    expect(responseDataFor(oneProduct, {}, [])).toStrictEqual({ table: {}, problems: [] });
  });

  it("and response.ts may export responseData without outputNames", async () => {
    const { productDir } = copyWith("one", responseTs({ rate: "rate.value" }));
    expect(await loadResponseExports(productDir)).toStrictEqual({ outputNames: {}, responseData: { rate: "rate.value" } });
  });
});

/* ---------- non-empty tables ---------- */

describe("a contract 1 responseData table", () => {
  let built: BuiltRelease;
  let plain: BuiltRelease;
  let both: BuiltRelease;
  beforeAll(async () => {
    plain = await buildCopy("one");
    // Written out of order on purpose: the kit sorts the keys.
    built = await buildCopy("one", responseTs({ rate: "rate.value", firstYearValue: "ledger[0].accountValue", ledger: "ledger" }));
    both = await buildCopy("one", `export const outputNames = { Rate: "guaranteedRate" };\n${responseTs({ rate: "rate" })}`);
  });

  it("is written as responseData on the operation after workbook, keys sorted", () => {
    expect(built.manifest.operations).toStrictEqual({
      illustrate: {
        workbook: { inputs: ["Premium", "Years"], outputs: ["Ledger", "Rate"] },
        responseData: { firstYearValue: "ledger[0].accountValue", ledger: "ledger", rate: "rate.value" },
      },
    });
    const text = readFileSync(join(built.dir, "release.json"), "utf8");
    expect(Object.keys(JSON.parse(text).operations.illustrate.responseData)).toStrictEqual(["firstYearValue", "ledger", "rate"]);
    const contract = readJson(join(built.dir, "contract.json"));
    expect(Object.keys(contract.operations.illustrate)).toStrictEqual(["workbook", "responseData", "request", "model"]);
    expect(contract.operations.illustrate.responseData).toStrictEqual(built.manifest.operations.illustrate!.responseData);
  });

  it("goes after outputNames when the release also renames outputs", () => {
    const contract = readJson(join(both.dir, "contract.json"));
    expect(Object.keys(both.manifest.operations.illustrate!)).toStrictEqual(["workbook", "outputNames", "responseData"]);
    expect(Object.keys(contract.operations.illustrate)).toStrictEqual(["workbook", "outputNames", "responseData", "request", "model"]);
    expect(verifyReleaseDir(both.dir)).toStrictEqual([]);
    expect(parseCanonicalReleaseJson(readFileSync(join(both.dir, "release.json"), "utf8"))).toStrictEqual(both.manifest);
  });

  it("changes the release ID through contract.json only", () => {
    expect(built.manifest.releaseId).not.toBe(plain.manifest.releaseId);
    const changed = built.manifest.files.filter((f) => plain.manifest.files.find((p) => p.path === f.path)?.sha256 !== f.sha256).map((f) => f.path);
    expect(changed).toStrictEqual(["contract.json"]);
  });

  it("verifies, and the publisher reads it as canonical", () => {
    expect(verifyReleaseDir(built.dir)).toStrictEqual([]);
    expect(parseCanonicalReleaseJson(readFileSync(join(built.dir, "release.json"), "utf8"))).toStrictEqual(built.manifest);
  });

  it("is refused by the folder check when release.json and contract.json disagree on it", () => {
    const dir = mkdtempSync(join(tmpdir(), "illustrations-data-verify-"));
    copies.push(dir);
    const target = join(dir, built.manifest.releaseId);
    cpSync(built.dir, target, { recursive: true });
    const path = join(target, "release.json");
    const m = readJson(path);
    m.operations.illustrate.responseData.rate = "rate";
    writeFileSync(path, `${JSON.stringify(m, null, 2)}\n`);
    expect(verifyReleaseDir(target)).toStrictEqual(["release.json and contract.json differ in operations.illustrate.responseData"]);
    delete m.operations.illustrate.responseData;
    writeFileSync(path, `${JSON.stringify(m, null, 2)}\n`);
    expect(verifyReleaseDir(target)).toStrictEqual(["contract.json has operations.illustrate.responseData and release.json does not"]);
  });

  it("is refused in release.json when contract.json lacks it", () => {
    const contract = readJson(join(built.dir, "contract.json"));
    delete contract.operations.illustrate.responseData;
    expect(declarationMismatches(built.manifest, contract)).toStrictEqual(["contract.json has no operations.illustrate.responseData"]);
  });

  it("is not in logic.mjs", async () => {
    expect(readFileSync(join(built.dir, "logic.mjs"), "utf8")).not.toContain("firstYearValue");
  });
});

describe("a contract 2 responseData table", () => {
  let built: BuiltRelease;
  beforeAll(async () => {
    built = await buildCopy("runs", responseTs({ rate: "rate.value", productName: "productName", currentRates: "workbookVersions.rates" }));
  });

  it("is written as responseData on the operation after runs and runOrder, keys sorted", () => {
    if (built.manifest.schemaVersion !== 2) throw new Error("expected schemaVersion 2");
    const op = built.manifest.operations.illustrate!;
    expect(Object.keys(op)).toStrictEqual(["runs", "runOrder", "responseData"]);
    expect(op.responseData).toStrictEqual({ currentRates: "workbookVersions.rates", productName: "productName", rate: "rate.value" });
    const contract = readJson(join(built.dir, "contract.json"));
    expect(Object.keys(contract.operations.illustrate)).toStrictEqual(["runs", "runOrder", "responseData", "request", "model"]);
    expect(contract.operations.illustrate.responseData).toStrictEqual(op.responseData);
    // Nothing on the services: responseData is about the model, not a workbook.
    expect(JSON.stringify(built.manifest.services)).not.toContain("responseData");
  });

  it("verifies, and the publisher reads it as canonical", () => {
    expect(verifyReleaseDir(built.dir)).toStrictEqual([]);
    expect(parseCanonicalReleaseJson(readFileSync(join(built.dir, "release.json"), "utf8"))).toStrictEqual(built.manifest);
  });

  it("is refused when release.json and contract.json disagree on it", () => {
    const contract = readJson(join(built.dir, "contract.json"));
    contract.operations.illustrate.responseData.rate = "rate";
    expect(declarationMismatches(built.manifest, contract)).toStrictEqual(["release.json and contract.json differ in operations.illustrate.responseData"]);
    delete contract.operations.illustrate.responseData;
    expect(declarationMismatches(built.manifest, contract)).toStrictEqual(["contract.json has no operations.illustrate.responseData"]);
    const m = clone(built.manifest) as any;
    delete m.operations.illustrate.responseData;
    expect(declarationMismatches(m, readJson(join(built.dir, "contract.json")))).toStrictEqual([
      "contract.json has operations.illustrate.responseData and release.json does not",
    ]);
  });
});

/* ---------- the rules on names and paths ---------- */

describe("responseData is refused", () => {
  const LONG_PATH = `a${".b".repeat(100)}`; // 201 characters
  it.each([
    ["when it is not an object", [], [`${ONE} must be an object of names to paths`]],
    ["when it is text", "rate", [`${ONE} must be an object of names to paths`]],
    ["a name starting with a digit", { "1rate": "rate" }, [`${ONE} "1rate": the name must match ^[A-Za-z][A-Za-z0-9_]{0,63}$`]],
    ["a name starting with an underscore", { _rate: "rate" }, [`${ONE} "_rate": the name must match ^[A-Za-z][A-Za-z0-9_]{0,63}$`]],
    ["a name with a dot", { "a.b": "rate" }, [`${ONE} "a.b": the name must match ^[A-Za-z][A-Za-z0-9_]{0,63}$`]],
    ["a name of 65 characters", { [`r${"a".repeat(64)}`]: "rate" }, [`${ONE} "r${"a".repeat(64)}": the name must match ^[A-Za-z][A-Za-z0-9_]{0,63}$`]],
    ["a path that is not text", { rate: 5 }, [`${ONE} "rate": the path 5 must be text`]],
    ["an empty path", { rate: "" }, [`${ONE} "rate": the path must be 1 to 200 characters (has 0)`]],
    ["a path of 201 characters", { rate: LONG_PATH }, [`${ONE} "rate": the path must be 1 to 200 characters (has 201)`]],
    ["a path starting at document", { footer: "document.footer" }, [`${ONE} "footer": the path may not start at document: the model's document key is page-only content and is never returned`]],
    ["the document key itself", { page: "document" }, [`${ONE} "page": the path may not start at document: the model's document key is page-only content and is never returned`]],
    ["a path naming __proto__", { p: "rate.__proto__" }, [`${ONE} "p": the path may not name "__proto__"`]],
    ["a path naming constructor", { p: "constructor" }, [`${ONE} "p": the path may not name "constructor"`]],
    ["a path naming prototype", { p: "ledger[0].prototype" }, [`${ONE} "p": the path may not name "prototype"`]],
  ])("%s", (_what, raw, messages) => {
    expect(responseDataFor(oneProduct, raw, modelsOf("one")).problems).toStrictEqual(messages);
  });

  const SHAPE =
    `${ONE} "rate": the path must be a key, then any number of .key or [n] steps (a key: a letter or underscore, then letters, digits or underscores; n: 0 or a number without a leading zero, at most 6 digits)`;
  it.each([
    ["starting with an index", "[0]"],
    ["starting with a dot", ".rate"],
    ["ending with a dot", "rate."],
    ["with two dots", "rate..value"],
    ["with a key starting with a digit", "ledger.0"],
    ["with a space", "rate value"],
    ["with a hyphen", "rate-value"],
    ["with a quoted key", 'ledger["x"]'],
    ["with an index with a leading zero", "ledger[01]"],
    ["with an index of 7 digits", "ledger[1000000]"],
    ["with a negative index", "ledger[-1]"],
    ["with an empty index", "ledger[]"],
    ["with a dot before an index", "ledger.[0]"],
  ])("a path %s", (_what, path) => {
    expect(responseDataFor(oneProduct, { rate: path }, modelsOf("one")).problems).toStrictEqual([SHAPE]);
  });

  it("with more than 200 entries", () => {
    const raw = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`v${i}`, "rate"]));
    expect(responseDataProblems(ONE, raw)).toStrictEqual([`${ONE} has 201 entries; at most 200 are allowed`]);
    expect(responseDataFor(oneProduct, raw, modelsOf("one")).problems).toStrictEqual([`${ONE} has 201 entries; at most 200 are allowed`]);
  });

  it("but 200 entries and a 200-character path are allowed", () => {
    const raw = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`v${i}`, `a${".b".repeat(99)}c`]));
    expect(`a${".b".repeat(99)}c`).toHaveLength(200);
    expect(responseDataProblems(ONE, raw)).toStrictEqual([]);
  });

  it.each([
    ["a key with underscores", "_private_value.x_1"],
    ["index 0", "ledger[0]"],
    ["a 6-digit index", "ledger[999999]"],
    ["nested indexes", "grid[1][2].value"],
    ["a key named documents (only the key document is page-only)", "documents.x"],
    ["document further down the path", "summary.document"],
  ])("but a path with %s is well formed", (_what, path) => {
    expect(parsePath(path)).toHaveProperty("steps");
  });

  it('written with a "__proto__" key, which would read as an empty table', async () => {
    const { productDir } = copyWith("one", 'export const responseData = { __proto__: { rate: "rate.value" } };\n');
    const raw = await loadResponseData(productDir);
    expect(Object.keys(raw as object)).toStrictEqual([]);
    const message = `${ONE} must be a plain object: a "__proto__" key in an object literal sets the object's prototype instead of naming an entry, so the table would read as empty`;
    expect(responseDataFor(oneProduct, raw, modelsOf("one")).problems).toStrictEqual([message]);
    expect(responseDataProblems(ONE, Object.create({ rate: "rate" }))).toStrictEqual([message]);
  });

  it("but an object without a prototype is a plain object", () => {
    const raw = Object.assign(Object.create(null) as Record<string, string>, { rate: "rate.value" });
    expect(responseDataFor(oneProduct, raw, modelsOf("one"))).toStrictEqual({ table: { rate: "rate.value" }, problems: [] });
  });

  it("and the build stops, naming the product's response.ts", async () => {
    const { root, key } = copyWith("one", responseTs({ footer: "document.footer" }));
    await expect(build(root, key)).rejects.toThrow(
      /products\/sample-one\/response\.ts breaks the responseData rules:\nproducts\/sample-one\/response\.ts: responseData "footer": the path may not start at document/,
    );
  });

  it("when response.ts also exports something else", async () => {
    const { productDir } = copyWith("one", `${responseTs({ rate: "rate" })}export const extra = 1;\n`);
    await expect(loadResponseData(productDir)).rejects.toThrow("response.ts must export only outputNames and responseData; it also exports extra.");
  });

  it("is not a key product.ts may declare on an operation: the table lives in response.ts", () => {
    const p1 = clone(oneProduct) as any;
    p1.operations.illustrate.responseData = { rate: "rate" };
    expect(checkProduct(p1)).toStrictEqual(["operation illustrate: responseData belongs in response.ts, not product.ts"]);
    const p2 = clone(runsProduct) as any;
    p2.operations.illustrate.responseData = { rate: "rate" };
    expect(checkProduct(p2)).toStrictEqual(['operation illustrate has an unknown key "responseData"']);
  });
});

/* ---------- every path must resolve in every saved case ---------- */

describe("each path is walked in the model of every saved case", () => {
  it.each([
    ["a key the model does not have", { bonus: "bonus.value" }, `${ONE} "bonus": the path "bonus.value" does not resolve in saved case basic: the model has no key "bonus"`],
    ["a key under a figure that is not there", { rate: "rate.amount" }, `${ONE} "rate": the path "rate.amount" does not resolve in saved case basic: rate has no key "amount"`],
    ["a key under a number", { rate: "rate.value.x" }, `${ONE} "rate": the path "rate.value.x" does not resolve in saved case basic: rate.value is not an object, so it has no key "x"`],
    ["a key under text", { prepared: "preparedOn.iso" }, `${ONE} "prepared": the path "preparedOn.iso" does not resolve in saved case basic: preparedOn is not an object, so it has no key "iso"`],
    ["a key under a list", { year: "ledger.year" }, `${ONE} "year": the path "ledger.year" does not resolve in saved case basic: ledger is not an object, so it has no key "year"`],
    ["an index past the end", { third: "ledger[2]" }, `${ONE} "third": the path "ledger[2]" does not resolve in saved case basic: ledger has no item [2] (it has 2)`],
    ["an index into an object", { first: "rate[0]" }, `${ONE} "first": the path "rate[0]" does not resolve in saved case basic: rate is not a list, so it has no item [0]`],
    ["an inherited property", { text: "rate.toString" }, `${ONE} "text": the path "rate.toString" does not resolve in saved case basic: rate has no key "toString"`],
    ["an inherited property of a list", { size: "ledger.length" }, `${ONE} "size": the path "ledger.length" does not resolve in saved case basic: ledger is not an object, so it has no key "length"`],
  ])("refused: %s", (_what, raw, message) => {
    expect(responseDataFor(oneProduct, raw, modelsOf("one")).problems).toStrictEqual([message]);
  });

  it("accepted: plain numbers, whole figures, lists, list items and text", () => {
    const raw = { rate: "rate.value", rateFigure: "rate", ledger: "ledger", lastValue: "ledger[1].accountValue.value", ref: "premium.source.ref", preparedOn: "preparedOn" };
    expect(responseDataFor(oneProduct, raw, modelsOf("one")).problems).toStrictEqual([]);
  });

  it("contract 2: a path must resolve in every saved case, not only one", () => {
    // The small case has three rows, the large case two.
    expect(responseDataFor(runsProduct, { third: "rows[2].current.value" }, modelsOf("runs")).problems).toStrictEqual([
      `${RUNS} "third": the path "rows[2].current.value" does not resolve in saved case large: rows has no item [2] (it has 2)`,
    ]);
    expect(responseDataFor(runsProduct, { second: "rows[1].guaranteed.value" }, modelsOf("runs"))).toStrictEqual({ table: { second: "rows[1].guaranteed.value" }, problems: [] });
  });

  it("names every case a path fails in", () => {
    expect(savedCaseModelProblems("t", { x: "missing" }, [{ name: "a", model: {} }, { name: "b", model: { other: 1 } }])).toStrictEqual([
      't "x": the path "missing" does not resolve in saved case a: the model has no key "missing"',
      't "x": the path "missing" does not resolve in saved case b: the model has no key "missing"',
    ]);
  });

  it("a null at the end of a path resolves; a null part way does not", () => {
    const model = { glwb: null, parties: [{ age: null }] };
    expect(unresolvedAt(model, [{ key: "glwb" }])).toBeNull();
    expect(unresolvedAt(model, [{ key: "parties" }, { index: 0 }, { key: "age" }])).toBeNull();
    expect(unresolvedAt(model, [{ key: "glwb" }, { key: "startYear" }])).toBe('glwb is not an object, so it has no key "startYear"');
    expect(unresolvedAt(model, [{ key: "parties" }, { index: 0 }, { key: "age" }, { key: "value" }])).toBe('parties[0].age is not an object, so it has no key "value"');
  });

  it("a hole in a list does not resolve", () => {
    // eslint-disable-next-line no-sparse-arrays
    expect(unresolvedAt({ list: [1, , 3] }, [{ key: "list" }, { index: 1 }])).toBe("list has no item [1] (it has 3)");
  });

  it("a table cannot be checked without saved cases", () => {
    expect(responseDataFor(oneProduct, { rate: "rate.value" }, []).problems).toStrictEqual([
      `${ONE}: the product has no saved cases, so the paths cannot be checked; add a saved case first`,
    ]);
  });

  it("the build stops on a path that does not resolve", async () => {
    const { root, key } = copyWith("runs", responseTs({ third: "rows[2]" }));
    await expect(build(root, key)).rejects.toThrow(
      'products/sample-runs/response.ts breaks the responseData rules:\nproducts/sample-runs/response.ts: responseData "third": the path "rows[2]" does not resolve in saved case large: rows has no item [2] (it has 2)',
    );
  });

  it("the build accepts a path that ends at a null in a saved case", async () => {
    const { root, key, productDir } = copyWith("one", responseTs({ notes: "notes" }));
    const logic = join(productDir, "logic.ts");
    writeFileSync(logic, readFileSync(logic, "utf8").replace("    ledger,\n", "    ledger,\n    notes: null,\n"));
    const golden = join(productDir, "fixtures", "basic.model.json");
    const model = readJson(golden);
    const withNotes = Object.fromEntries(Object.entries(model).flatMap(([k, v]) => (k === "ledger" ? [[k, v], ["notes", null]] : [[k, v]])));
    writeFileSync(golden, `${JSON.stringify(withNotes, null, 2)}\n`);
    const built = await build(root, key);
    expect(built.manifest.operations.illustrate).toHaveProperty("responseData", { notes: "notes" });
    expect(verifyReleaseDir(built.dir)).toStrictEqual([]);
  });
});

/* ---------- response.ts stays out of logic.mjs ---------- */

describe("response.ts with responseData", () => {
  it("is refused in logic.mjs when the mapping code imports it", async () => {
    const { productDir } = copyWith("one", responseTs({ rate: "rate.value" }));
    const logic = join(productDir, "logic.ts");
    writeFileSync(logic, `import { responseData } from "./response.ts";\nexport const data = responseData;\n${readFileSync(logic, "utf8")}`);
    await expect(bundleLogic(productDir)).rejects.toThrow(
      "products/sample-one/response.ts is build-time data for the JSON answer (names and returned values); logic.ts and what it imports (data.ts, cv-outputs.ts, ...) must not import it",
    );
  });
});

/* ---------- refusals in a built release.json ---------- */

describe("responseData in release.json is refused by the folder check and the publisher", () => {
  let one: BuiltRelease;
  let runs: BuiltRelease;
  beforeAll(async () => {
    one = await buildCopy("one", `export const outputNames = { Rate: "guaranteedRate" };\n${responseTs({ rate: "rate.value", ledger: "ledger" })}`);
    runs = await buildCopy("runs", responseTs({ rate: "rate.value", rows: "rows" }));
  });

  const V1_KEYS =
    "release.json: operation illustrate must have exactly workbook, then outputNames when the release renames outputs, then responseData when it returns model values (schemaVersion 1)";
  const V2_KEYS = "release.json: operation illustrate must have exactly runs and runOrder, then responseData when the release returns model values (schemaVersion 2)";

  const reorder = (op: any, first: string) => {
    const value = op[first];
    const rest = Object.entries(op).filter(([k]) => k !== first);
    for (const k of Object.keys(op)) delete op[k];
    op[first] = value;
    for (const [k, v] of rest) op[k] = v;
  };

  it.each([
    ["empty", (op: any) => (op.responseData = {}), "release.json: operation illustrate: responseData must not be empty (leave it out when nothing is returned)"],
    ["not an object", (op: any) => (op.responseData = ["rate"]), "release.json: operation illustrate: responseData must be an object of names to paths"],
    ["with a bad name", (op: any) => (op.responseData = { "a-b": "rate" }), 'release.json: operation illustrate: responseData "a-b": the name must match ^[A-Za-z][A-Za-z0-9_]{0,63}$'],
    [
      "with a path into document",
      (op: any) => (op.responseData = { footer: "document.footer" }),
      'release.json: operation illustrate: responseData "footer": the path may not start at document: the model\'s document key is page-only content and is never returned',
    ],
    ["with its keys out of order", (op: any) => (op.responseData = { rate: "rate.value", ledger: "ledger" }), "release.json: operation illustrate: responseData keys must be in sorted order"],
    ["before outputNames", (op: any) => reorder(op, "responseData"), V1_KEYS],
    ["beside another key", (op: any) => (op.data = {}), V1_KEYS],
  ])("schemaVersion 1: %s", (_what, change, message) => {
    expect(manifestVersionProblems(one.manifest)).toStrictEqual([]);
    const m = clone(one.manifest) as any;
    change(m.operations.illustrate);
    expect(manifestVersionProblems(m)).toStrictEqual([message]);
    expect(() => canonicalManifest(m)).toThrow(message);
  });

  it.each([
    ["empty", (op: any) => (op.responseData = {}), "release.json: operation illustrate: responseData must not be empty (leave it out when nothing is returned)"],
    ["with a path naming __proto__", (op: any) => (op.responseData = { p: "rows.__proto__" }), 'release.json: operation illustrate: responseData "p": the path may not name "__proto__"'],
    ["with its keys out of order", (op: any) => (op.responseData = { rows: "rows", rate: "rate.value" }), "release.json: operation illustrate: responseData keys must be in sorted order"],
    ["before runs", (op: any) => reorder(op, "responseData"), V2_KEYS],
    [
      "without responseData, written runOrder then runs",
      (op: any) => {
        delete op.responseData;
        reorder(op, "runOrder");
      },
      V2_KEYS,
    ],
    ["beside another key", (op: any) => (op.data = {}), V2_KEYS],
  ])("schemaVersion 2: %s", (_what, change, message) => {
    expect(manifestVersionProblems(runs.manifest)).toStrictEqual([]);
    const m = clone(runs.manifest) as any;
    change(m.operations.illustrate);
    expect(manifestVersionProblems(m)).toStrictEqual([message]);
    expect(() => canonicalManifest(m)).toThrow(message);
  });

  it("schemaVersion 2: responseData on a service", () => {
    const m = clone(runs.manifest) as any;
    m.services.values.responseData = { rate: "rate" };
    expect(manifestVersionProblems(m)).toContain('release.json: service values has an unknown key "responseData"');
  });

  it("a table with a prototype in a manifest read back", () => {
    const m = clone(one.manifest) as any;
    m.operations.illustrate.responseData = Object.create({ rate: "rate" });
    expect(manifestVersionProblems(m)).toStrictEqual([
      'release.json: operation illustrate: responseData must be a plain object: a "__proto__" key in an object literal sets the object\'s prototype instead of naming an entry, so the table would read as empty',
    ]);
  });
});
