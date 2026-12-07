/* The built logic.mjs and the release folder. */

import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listCases, loadCase, loadPreparedOn, runCase } from "../src/fixtures.ts";
import {
  buildRelease,
  bundleLogic,
  declarationMismatches,
  carriageReturnProblems,
  checkLogicExports,
  contentTypeFor,
  describeFiles,
  documentFiles,
  loadLogicFromCode,
  releaseIdFor,
  scanLogicCode,
  scanTypst,
  verifyReleaseDir,
  type BuiltRelease,
} from "../src/release.ts";
import type { Logic, ProductDefinition } from "../src/types.ts";
import { sampleDefinitionKey, sampleDir, sampleKey, sampleLogic as sourceLogic, sampleProduct as product, sampleRoot } from "./sample-product.ts";
import { illustrations, kitRoot, projectCopy, SOURCE_REPOSITORY } from "./helpers.ts";

const cases = listCases(sampleDir);
const preparedOn = loadPreparedOn(sampleDir);

describe("the bundled logic.mjs", () => {
  let code = "";
  let built: Logic;
  beforeAll(async () => {
    code = await bundleLogic(sampleDir);
    built = (await loadLogicFromCode(code)) as Logic;
  });

  it("has no import of any kind and does not touch the clock, timers, process, network or files", () => {
    expect(scanLogicCode(code)).toStrictEqual([]);
    expect(code).not.toMatch(/\bimport\s*[({"'*\w]/);
    expect(code).not.toMatch(/\brequire\s*\(/);
  });

  it("loads from a data: URL and exports the runtime contract", () => {
    expect(built.runtimeContract).toBe(1);
    expect(built.contractVersion).toBe("1.0");
    expect(checkLogicExports(built, product)).toStrictEqual([]);
  });

  it.each(cases)("gives the same inputs and model as the source for case %s", (name) => {
    const c = loadCase(sampleDir, name);
    expect(runCase(built, "illustrate", c, preparedOn)).toStrictEqual(runCase(sourceLogic, "illustrate", c, preparedOn));
  });

  it("gives the same problems as the source for a bad request", () => {
    const ctx = { preparedOn, workbookVersion: null };
    const bad = { Premium: -4, OwnerType: "zz" };
    expect(built.operations.illustrate!.prepare(bad, ctx)).toStrictEqual(sourceLogic.operations.illustrate!.prepare(bad, ctx));
  });
});

describe("scanLogicCode refuses", () => {
  it.each([
    ["a static import", `import fs from "node:fs"; export default {};`, /has an import/],
    ["a bare import", `import "node:fs"; export default {};`, /has an import/],
    ["a re-export", `export { readFile } from "node:fs";`, /re-exports/],
    ["a dynamic import", `export default { f() { return import("node:fs"); } };`, /dynamic import/],
    ["require", `const fs = require("fs"); export default {};`, /uses require/],
    ["import.meta", `export default { u: import.meta.url };`, /uses import\.meta/],
    ["Date.now", `export default { t: () => Date.now() };`, /uses Date \(the clock\)/],
    ["new Date", `export default { t: () => new Date() };`, /uses Date \(the clock\)/],
    ["performance", `export default { t: () => performance.now() };`, /the clock/],
    ["setTimeout", `setTimeout(() => {}, 1); export default {};`, /timers/],
    ["queueMicrotask", `queueMicrotask(() => {}); export default {};`, /timers/],
    ["process", `export default { e: () => process.env.KEY };`, /uses process/],
    ["fetch", `export default { f: () => fetch("https://example.com") };`, /the network/],
    ["globalThis", `export default { f: () => globalThis["fe" + "tch"] };`, /reaching globals/],
    ["eval", `export default { f: (s) => eval(s) };`, /running generated code/],
    ["the Function constructor", `export default { f: () => Function("return 1")() };`, /running generated code/],
    ["a constructor escape", `export default { f: () => ({}).constructor.constructor("return 1")() };`, /constructor/],
    ["Math.random", `export default { f: () => Math.random() };`, /randomness/],
    ["Intl", `export default { f: (n) => new Intl.NumberFormat("en-US").format(n) };`, /locale data/],
    ["localeCompare", `export default { f: (xs) => xs.sort((a, b) => a.localeCompare(b)) };`, /uses a\.localeCompare \(locale data/],
    ["toLocaleUpperCase", `export default { f: (s) => s.toLocaleUpperCase() };`, /locale data/],
    ["toLocaleLowerCase", `export default { f: (s) => s.toLocaleLowerCase() };`, /locale data/],
    ["toLocaleString", `export default { f: (n) => n.toLocaleString("en-US") };`, /locale data/],
    ["Reflect", `export default { f: () => Reflect.get(() => 0, "constructor") };`, /uses Reflect \(reaching properties indirectly\)/],
    ["Proxy", `export default { f: () => new Proxy({}, {}) };`, /uses Proxy \(reaching properties indirectly\)/],
    ["a constructor key put together", `export default { f: () => (() => 0)["constr" + "uctor"]("return 1")() };`, /has the text "constructor"/],
    ["a constructor key in a variable", `const k = "constr" + "uctor"; export default { f: () => (() => 0)[k]("return 1")() };`, /constructor/],
    ["a computed key on a function", `export default { f: (k) => (function () {})[k] };`, /computed property of a function/],
    ["__proto__", `export default { f: (o) => o.__proto__ };`, /^uses o\.__proto__ \(reaching prototypes\)$/],
    ["code that does not parse", `export default {`, /does not parse/],
  ])("%s", (_why, code, message) => {
    const problems = scanLogicCode(code);
    expect(problems.length, JSON.stringify(problems)).toBeGreaterThan(0);
    expect(problems.map((p) => p.message).join("\n")).toMatch(message);
  });

  it("but allows the same words as property names", () => {
    expect(scanLogicCode(`const o = { process: 1, Date: "x", fetch() {} }; o.Date; o.process; export default o;`)).toStrictEqual([]);
  });

  it.each([
    ["toString", `export default { f: (x) => x.toString() };`],
    ["hasOwnProperty", `export default { f: (o, k) => o.hasOwnProperty(k) };`],
    ["valueOf", `export default { f: (x) => x.valueOf() };`],
    ["isPrototypeOf and propertyIsEnumerable", `export default { f: (a, b) => a.isPrototypeOf(b) || a.propertyIsEnumerable("x") };`],
    ["computed access on data", `const by = { a: 1 }; const xs = [1, 2]; export default { f: (k, i) => by[k] + xs[i] + xs[0] + by["a"] };`],
    ["string concatenation", `export default { f: (n) => "WDType" + n + "-" + "x" };`],
    ["the word constructor in longer text", `export default { t: "the constructor's note" };`],
  ])("and allows ordinary code: %s", (_why, code) => {
    expect(scanLogicCode(code)).toStrictEqual([]);
  });
});

describe("Typst checks", () => {
  it("refuse package imports and today's date", () => {
    expect(scanTypst("main.typ", `#import "@preview/cetz:0.3.0": canvas`)).toStrictEqual(["main.typ:1: imports a package"]);
    expect(scanTypst("main.typ", `#let d = datetime.today()`)).toStrictEqual(["main.typ:1: uses datetime.today()"]);
    // Comments are read too (docs/PAGES.md).
    expect(scanTypst("main.typ", `// no datetime.today() here\n// nor #import "@preview/cetz:0.3.0"`)).toStrictEqual(["main.typ:1: uses datetime.today()", "main.typ:2: imports a package"]);
    expect(scanTypst("main.typ", `#import "lib/fmt.typ": money\n#let d = datetime(year: 2026, month: 11, day: 16)`)).toStrictEqual([]);
  });

  it("refuse an undeclared documents folder and a declared document without its entry", () => {
    const dir = mkdtempSync(join(tmpdir(), "illustrations-docs-"));
    try {
      mkdirSync(join(dir, "documents", "illustration"), { recursive: true });
      writeFileSync(join(dir, "documents", "illustration", "main.typ"), "= Hello\n");
      const bare = { ...product, documents: {} } as ProductDefinition;
      expect(() => documentFiles(dir, bare)).toThrow(/does not declare a document "illustration"/);
      const declared = { ...product, documents: { illustration: { entry: "main.typ", engine: "typst", engineVersion: "0.15.1" } } } as ProductDefinition;
      expect(documentFiles(dir, declared).map((f) => f.path)).toStrictEqual(["documents/illustration/main.typ"]);
      const missing = { ...product, documents: { illustration: { entry: "other.typ", engine: "typst", engineVersion: "0.15.1" } } } as ProductDefinition;
      expect(() => documentFiles(dir, missing)).toThrow(/entry documents\/illustration\/other\.typ does not exist/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("line endings", () => {
  it("refuse a carriage return in a .json, .mjs, .ts or .typ file", () => {
    const crlf = Buffer.from("{\r\n}\r\n");
    expect(carriageReturnProblems([
      { path: "fixtures/a.json", bytes: crlf },
      { path: "logic.mjs", bytes: crlf },
      { path: `products/${sampleKey}/data.ts`, bytes: crlf },
      { path: "documents/illustration/main.typ", bytes: crlf },
      { path: "documents/illustration/fonts/a.ttf", bytes: crlf },
      { path: "fixtures/b.json", bytes: Buffer.from("{\n}\n") },
    ])).toStrictEqual([
      "fixtures/a.json: has a carriage return (CR); use LF line endings",
      "logic.mjs: has a carriage return (CR); use LF line endings",
      `products/${sampleKey}/data.ts: has a carriage return (CR); use LF line endings`,
      "documents/illustration/main.typ: has a carriage return (CR); use LF line endings",
    ]);
  });

  it("are fixed to LF for text and binary for fonts and images by .gitattributes", () => {
    const attrs = readFileSync(join(kitRoot, ".gitattributes"), "utf8");
    expect(attrs).toMatch(/^\* text=auto eol=lf$/m);
    for (const ext of ["ttf", "otf", "png"]) expect(attrs).toMatch(new RegExp(`^\\*\\.${ext} binary$`, "m"));
  });

  it("make the build refuse a CRLF saved case or a CRLF mapping source", async () => {
    const copy = projectCopy(sampleRoot);
    try {
      const fixture = join(copy, "products", sampleKey, "fixtures", "single.json");
      const build = () => buildRelease({ repoRoot: copy, productKey: sampleKey, outRoot: join(copy, "out"), sourceRepository: "a/b", sourceCommit: null });
      writeFileSync(fixture, readFileSync(fixture, "utf8").replace(/\n/g, "\r\n"));
      await expect(build()).rejects.toThrow(/fixtures\/single\.json: has a carriage return/);
      writeFileSync(fixture, readFileSync(join(sampleDir, "fixtures", "single.json")));
      const source = join(copy, "products", sampleKey, "version.ts");
      writeFileSync(source, readFileSync(source, "utf8").replace(/\n/g, "\r\n"));
      await expect(build()).rejects.toThrow(`products/${sampleKey}/version.ts: has a carriage return`);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});

describe("the release ID", () => {
  // documents, constants and derivations are in release.json, which is not
  // hashed. contract.json carries them too, so changing any of them alone
  // must give another release ID. Each build uses its own copy of the
  // repository, because a module is loaded once per path.
  const copies: string[] = [];
  const original = readFileSync(join(sampleDir, "product.ts"), "utf8");
  const buildWith = async (productText: string) => {
    const copy = projectCopy(sampleRoot);
    copies.push(copy);
    writeFileSync(join(copy, "products", sampleKey, "product.ts"), productText);
    return buildRelease({ repoRoot: copy, productKey: sampleKey, outRoot: join(copy, "out"), sourceRepository: "a/b", sourceCommit: null });
  };
  let unchanged: BuiltRelease;
  beforeAll(async () => {
    unchanged = await buildWith(original);
  });
  afterAll(() => {
    for (const c of copies) rmSync(c, { recursive: true, force: true });
  });

  it.each([
    ["only a derivation's wording", `reason: "Printed in the summary; the sample workbook does not return it."`, `reason: "Printed in the summary, reworded."`],
    ["only a document's engine version", 'engine: "typst", engineVersion: "0.15.1"', 'engine: "typst", engineVersion: "0.15.2"'],
    ["only a constant's reason", `"The age the sample contract matures at."`, '"The age the sample contract matures at, reworded."'],
  ])("changes when %s changes", async (_what, from, to) => {
    expect(original).toContain(from);
    const after = await buildWith(original.replace(from, to));
    expect(after.manifest.releaseId).not.toBe(unchanged.manifest.releaseId);
    const changed = after.manifest.files.filter((f) => unchanged.manifest.files.find((b) => b.path === f.path)?.sha256 !== f.sha256).map((f) => f.path);
    expect(changed).toStrictEqual(["contract.json"]);
  });

  it("is built from a contract.json that agrees with release.json", () => {
    const contract = JSON.parse(readFileSync(join(unchanged.dir, "contract.json"), "utf8")) as Record<string, unknown>;
    expect(Object.keys(contract)).toStrictEqual(["schemaVersion", "definitionKey", "contractVersion", "operations", "documents", "constants", "derivations"]);
    for (const k of ["documents", "constants", "derivations"] as const) expect(contract[k]).toStrictEqual(unchanged.manifest[k]);
  });

  it("is checked by the folder check: a release.json that disagrees with contract.json fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "illustrations-disagree-"));
    copies.push(dir);
    const target = join(dir, unchanged.manifest.releaseId);
    cpSync(unchanged.dir, target, { recursive: true });
    expect(verifyReleaseDir(target)).toStrictEqual([]);
    const path = join(target, "release.json");
    const m = JSON.parse(readFileSync(path, "utf8")) as { derivations: { rule: string }[]; documents: { illustration: { engineVersion: string } } };
    m.derivations[0]!.rule = "Another rule.";
    m.documents.illustration.engineVersion = "0.16.0";
    writeFileSync(path, `${JSON.stringify(m, null, 2)}\n`);
    expect(verifyReleaseDir(target)).toStrictEqual(["release.json and contract.json differ in documents", "release.json and contract.json differ in derivations"]);
  });

  it.each([
    ["definitionKey", (m: any) => (m.definitionKey = "sample-carrier--other"), "release.json and contract.json differ in definitionKey"],
    ["contractVersion", (m: any) => (m.contractVersion = "9.9"), "release.json and contract.json differ in contractVersion"],
    ["a workbook input", (m: any) => m.operations.illustrate.workbook.inputs.reverse(), "release.json and contract.json differ in operations.illustrate.workbook"],
    ["a workbook output", (m: any) => m.operations.illustrate.workbook.outputs.pop(), "release.json and contract.json differ in operations.illustrate.workbook"],
    ["the operations' names", (m: any) => (m.operations = { other: m.operations.illustrate }), "release.json and contract.json differ in operations: not the same operations"],
  ])("finds a release.json that disagrees with contract.json in %s", (_what, change, message) => {
    const contract = JSON.parse(readFileSync(join(unchanged.dir, "contract.json"), "utf8")) as Record<string, unknown>;
    expect(declarationMismatches(unchanged.manifest, contract)).toStrictEqual([]);
    const m = JSON.parse(JSON.stringify(unchanged.manifest));
    change(m);
    expect(declarationMismatches(m, contract)).toContain(message);
  });

  it("finds a contract.json without a field release.json carries", () => {
    const contract = JSON.parse(readFileSync(join(unchanged.dir, "contract.json"), "utf8")) as Record<string, unknown>;
    delete contract.contractVersion;
    expect(declarationMismatches(unchanged.manifest, contract)).toStrictEqual(["contract.json has no contractVersion"]);
  });
});

describe("release files", () => {
  it("have the contract's content types and refuse others", () => {
    expect(contentTypeFor("logic.mjs")).toBe("text/javascript");
    expect(contentTypeFor("documents/illustration/fonts/a.ttf")).toBe("font/ttf");
    expect(() => contentTypeFor("documents/illustration/a.woff2")).toThrow(/not allowed/);
    expect(() => contentTypeFor("README")).toThrow(/not allowed/);
  });

  it("refuse bad paths", () => {
    for (const path of ["/logic.mjs", "a/../logic.mjs", "release.json", "a b.json", "a//b.json", "./a.json"]) {
      expect(() => describeFiles([{ path, bytes: new Uint8Array([1]) }]), path).toThrow();
    }
  });

  it("are sorted by path in code-point order, with the keys in the contract's order", () => {
    const files = describeFiles([
      { path: "b.json", bytes: Buffer.from("{}") },
      { path: "B.json", bytes: Buffer.from("{}") },
      { path: "a/z.json", bytes: Buffer.from("[]") },
    ]);
    expect(files.map((f) => f.path)).toStrictEqual(["B.json", "a/z.json", "b.json"]);
    expect(Object.keys(files[0]!)).toStrictEqual(["path", "sha256", "size", "contentType"]);
    expect(releaseIdFor(files)).toBe(createHash("sha256").update(JSON.stringify(files)).digest("hex"));
  });
});

describe("a built release", () => {
  let out = "";
  let built: BuiltRelease;
  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), "illustrations-release-"));
    built = await buildRelease({
      repoRoot: sampleRoot,
      productKey: sampleKey,
      outRoot: out,
      sourceRepository: SOURCE_REPOSITORY,
      sourceCommit: null,
    });
  });
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it("is written to <definitionKey>/<releaseId>/", () => {
    expect(relative(out, built.dir).split(sep)).toStrictEqual([sampleDefinitionKey, built.manifest.releaseId]);
  });

  it("writes release.json with the contract's key order", () => {
    const text = readFileSync(join(built.dir, "release.json"), "utf8");
    expect(text.endsWith("}\n")).toBe(true);
    const manifest = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(manifest)).toStrictEqual([
      "schemaVersion", "kind", "definitionKey", "clientKey", "productKey", "contractVersion", "runtime", "operations",
      "documents", "constants", "derivations", "sourceRepository", "sourceCommit", "files", "releaseId",
    ]);
    expect(text).toBe(`${JSON.stringify(manifest, null, 2)}\n`);
    expect(manifest.definitionKey).toBe(sampleDefinitionKey);
    expect(manifest.documents).toStrictEqual({ illustration: { entry: "documents/illustration/main.typ", engine: "typst", engineVersion: "0.15.1" } });
    expect((manifest.operations as Record<string, { workbook: { inputs: string[]; outputs: string[] } }>).illustrate?.workbook.outputs).toStrictEqual(["Ledger", "Rate"]);
    // response.ts's table is empty, so nothing is written next to workbook.
    expect(Object.keys((manifest.operations as Record<string, object>).illustrate!)).toStrictEqual(["workbook"]);
  });

  it("verifies: each checksum and size, and the release ID, recomputed from the bytes on disk", () => {
    expect(verifyReleaseDir(built.dir)).toStrictEqual([]);
    // Independently of the kit: list the folder, hash each file, rebuild the list.
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
    const types: Record<string, string> = { ".json": "application/json", ".mjs": "text/javascript", ".typ": "text/plain", ".ttf": "font/ttf", ".svg": "image/svg+xml" };
    const files = walk(built.dir)
      .map((full) => relative(built.dir, full).split(sep).join("/"))
      .filter((p) => p !== "release.json")
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((path) => {
        const bytes = readFileSync(join(built.dir, path));
        return { path, sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, contentType: types[path.slice(path.lastIndexOf("."))] };
      });
    const manifest = JSON.parse(readFileSync(join(built.dir, "release.json"), "utf8")) as { files: unknown; releaseId: string };
    expect(manifest.files).toStrictEqual(files);
    expect(manifest.releaseId).toBe(createHash("sha256").update(JSON.stringify(files)).digest("hex"));
  });

  it("holds logic.mjs, contract.json and every saved case with its approved model", () => {
    const paths = built.manifest.files.map((f) => f.path);
    expect(paths).toContain("logic.mjs");
    expect(paths).toContain("contract.json");
    for (const name of cases) {
      expect(paths).toContain(`fixtures/${name}.json`);
      expect(paths).toContain(`fixtures/${name}.model.json`);
    }
    expect(paths.some((p) => p.endsWith(".expected.json"))).toBe(false);
  });

  it("declares every constant and derivation", () => {
    expect(built.manifest.constants.map((c) => c.name)).toStrictEqual(product.constants.map((c) => c.name));
    expect(built.manifest.derivations.map((d) => d.name)).toStrictEqual(product.derivations.map((d) => d.name));
    expect(product.constants.length).toBeGreaterThan(0);
    expect(product.derivations.length).toBeGreaterThan(0);
  });

  it("has the same release ID when built from the command line in any folder: the root, a folder below it, or elsewhere with --root", () => {
    const project = projectCopy(sampleRoot);
    try {
      const idFrom = (cwd: string, ...args: string[]) => /release ([a-f0-9]{64})/.exec(illustrations(cwd, ["build-release", sampleKey, "--skip-design-print", "--out", join(project, "dist"), ...args]).stdout)?.[1];
      expect(idFrom(project)).toBe(built.manifest.releaseId);
      expect(idFrom(join(project, "products", sampleKey, "documents"))).toBe(built.manifest.releaseId);
      expect(idFrom(tmpdir(), "--root", project)).toBe(built.manifest.releaseId);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });

  it("has the same release ID when built again", async () => {
    const again = await buildRelease({ repoRoot: sampleRoot, productKey: sampleKey, outRoot: out, sourceRepository: SOURCE_REPOSITORY, sourceCommit: null });
    expect(again.manifest.releaseId).toBe(built.manifest.releaseId);
  });

  it("finds a changed file", () => {
    const copy = mkdtempSync(join(tmpdir(), "illustrations-tamper-"));
    try {
      const dir = join(copy, built.manifest.releaseId);
      mkdirSync(dir);
      for (const f of [...built.manifest.files.map((x) => x.path), "release.json"]) {
        mkdirSync(join(dir, f, ".."), { recursive: true });
        writeFileSync(join(dir, f), readFileSync(join(built.dir, f)));
      }
      writeFileSync(join(dir, "logic.mjs"), `${readFileSync(join(dir, "logic.mjs"), "utf8")}\n`);
      const problems = verifyReleaseDir(dir);
      expect(problems.some((p) => p.startsWith("logic.mjs: size"))).toBe(true);
      expect(problems.some((p) => p.startsWith("logic.mjs: SHA-256"))).toBe(true);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  it("reports a file that is not in release.json, dotfiles included, and a listed file that is missing", () => {
    const copy = mkdtempSync(join(tmpdir(), "illustrations-extra-"));
    try {
      const dir = join(copy, built.manifest.releaseId);
      cpSync(built.dir, dir, { recursive: true });
      expect(verifyReleaseDir(dir)).toStrictEqual([]);
      writeFileSync(join(dir, ".DS_Store"), "x");
      mkdirSync(join(dir, "fixtures", ".hidden"));
      writeFileSync(join(dir, "fixtures", ".hidden", "a.json"), "{}");
      rmSync(join(dir, "contract.json"));
      expect(verifyReleaseDir(dir)).toStrictEqual([
        ".DS_Store: on disk but not in release.json",
        "fixtures/.hidden/a.json: on disk but not in release.json",
        "contract.json: in release.json but not on disk",
      ]);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});
