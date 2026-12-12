/* The repository's layout (src/layout.ts) and the import fence
   (src/import-fence.ts): products in another folder than products/, as a
   repository that also holds screens has them, and a product that imports
   from outside its folder. The default layout is what every other test
   file builds; here it is checked that leaving the settings out changes
   nothing. */

import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { doctorChecks } from "../src/doctor.ts";
import { fenceScan, fencedBundleInputs, importFenceProblems, packageNameOf, writtenImports } from "../src/import-fence.ts";
import { layoutProblems, productPath, repoLayout } from "../src/layout.ts";
import { CLIENT_CI_WORKFLOW, KIT_NAME, KIT_VERSION, PUBLISH_WORKFLOW } from "../src/package.ts";
import { buildRelease, bundleLogic, productDirFor } from "../src/release.ts";
import { syncRepository } from "../src/sync.ts";
import { listProducts, productsFor, toolTargets } from "../src/targets.ts";
import { illustrationsTestConfig } from "../src/vitest.ts";
import { GOLDEN } from "./golden.ts";
import { illustrations, kitRoot, projectCopy, SOURCE_REPOSITORY } from "./helpers.ts";
import { oneKey, oneRoot, sampleKey, sampleRoot } from "./sample-product.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const write = (root: string, path: string, text: string) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
};
const edit = (root: string, path: string, change: (text: string) => string) => writeFileSync(join(root, path), change(readFileSync(join(root, path), "utf8")));
const editPackage = (root: string, change: (pkg: any) => void) =>
  edit(root, "package.json", (text) => {
    const pkg = JSON.parse(text);
    change(pkg);
    return JSON.stringify(pkg, null, 2);
  });

/** A sample's products in a repository, moved to `folder`, with these
 *  illustrata settings. */
function copyIn(sample: string, folder: string, settings: Record<string, unknown> = {}): string {
  const root = projectCopy(sample);
  dirs.push(root);
  if (folder !== "products") renameSync(join(root, "products"), join(root, folder));
  editPackage(root, (p) => Object.assign(p.illustrata, settings));
  return root;
}

const build = (root: string, productKey: string) => buildRelease({ repoRoot: root, productKey, outRoot: join(root, "out"), sourceRepository: SOURCE_REPOSITORY, sourceCommit: null });

describe("the layout settings", () => {
  it("are the old layout when left out, or when there is no package.json", () => {
    const root = mkdtempSync(join(tmpdir(), "illustrations-layout-"));
    dirs.push(root);
    expect(repoLayout(root)).toStrictEqual({ productsFolder: "products", contractsFolder: null, importFence: false });
    writeFileSync(join(root, "package.json"), JSON.stringify({ illustrata: { sourceRepository: "a/b" } }));
    expect(repoLayout(root)).toStrictEqual({ productsFolder: "products", contractsFolder: null, importFence: false });
    expect(productPath(root, "x")).toBe("products/x");
  });

  it("are read from package.json's illustrata block", () => {
    const root = copyIn(oneRoot, "pdf", { productsFolder: "pdf", contractsFolder: "contracts", importFence: true });
    expect(repoLayout(root)).toStrictEqual({ productsFolder: "pdf", contractsFolder: "contracts", importFence: true });
    expect(productDirFor(root, oneKey)).toBe(join(root, "pdf", oneKey));
    expect(productPath(root, oneKey)).toBe(`pdf/${oneKey}`);
  });

  it.each<[unknown, Record<string, unknown>, RegExp, ((root: string) => void)?]>([
    ["a path", { productsFolder: "src/pdf" }, /illustrata\.productsFolder must be one lower-case folder name/],
    ["a parent folder", { productsFolder: ".." }, /illustrata\.productsFolder must be one lower-case folder name/],
    ["empty", { productsFolder: "" }, /illustrata\.productsFolder must be one lower-case folder name/],
    ["upper case", { productsFolder: "Pdf" }, /illustrata\.productsFolder must be one lower-case folder name .*\(got "Pdf"\)/],
    ["a trailing dot", { productsFolder: "pdf." }, /illustrata\.productsFolder must be one lower-case folder name/],
    ["not text", { contractsFolder: 3 }, /illustrata\.contractsFolder must be one lower-case folder name/],
    ["upper-case contracts", { contractsFolder: "Contracts" }, /illustrata\.contractsFolder must be one lower-case folder name/],
    ["node_modules", { productsFolder: "node_modules" }, /illustrata\.productsFolder may not be node_modules/],
    ["dist as contracts", { contractsFolder: "dist" }, /illustrata\.contractsFolder may not be dist/],
    ["the screens' folder for products", { productsFolder: "ui" }, /illustrata\.productsFolder may not be ui: that name is for the screens; use "pdf"/],
    ["the contracts' name for products", { productsFolder: "contracts" }, /illustrata\.productsFolder may not be contracts: that name is for the contracts; use "pdf"/],
    ["the products folder as contracts", { productsFolder: "pdf", contractsFolder: "pdf" }, /contractsFolder must not be the products folder/],
    ["products as contracts", { productsFolder: "pdf", contractsFolder: "products" }, /illustrata\.contractsFolder may not be products: that name is for the products/],
    ["the screens' folder as contracts", { contractsFolder: "ui" }, /illustrata\.contractsFolder may not be ui: that name is for the screens/],
    ["a contracts folder holding screens", { contractsFolder: "shared" }, /illustrata\.contractsFolder is shared, but shared\/tool\/calculator\.manifest\.json is in it/, (root) => write(root, "shared/tool/calculator.manifest.json", "{}\n")],
    ["a contracts folder holding products", { contractsFolder: "shared" }, /illustrata\.contractsFolder is shared, but shared\/x\/product\.ts is in it/, (root) => write(root, "shared/x/product.ts", "export default {};\n")],
    ["a fence that is not true or false", { importFence: "yes" }, /illustrata\.importFence must be true or false/],
  ])("refuse %s", async (_what, settings, message, setUp) => {
    const root = copyIn(oneRoot, "products", settings);
    setUp?.(root);
    expect(layoutProblems(root)[0]).toMatch(message);
    expect(() => repoLayout(root)).toThrow(message);
    expect(() => listProducts(root)).toThrow(message);
    expect((await doctorChecks(root)).filter((r) => r.status === "missing").map((r) => r.message)).toContainEqual(expect.stringMatching(message));
  });
});

describe("products in another folder", () => {
  it("are found, named in messages, and their tools run from there", () => {
    const root = copyIn(sampleRoot, "pdf", { productsFolder: "pdf" });
    expect(listProducts(root)).toStrictEqual([sampleKey]);
    expect(() => productsFor(root, "nope")).toThrow(`There is no product "nope" (pdf/nope/product.ts). Products: ${sampleKey}`);
    expect(() => toolTargets(root, ["nope", sampleKey])).toThrow(`pdf/${sampleKey}/tools/nope.ts does not exist`);
    // A products/ folder left behind is not read.
    mkdirSync(join(root, "products", "stale"), { recursive: true });
    writeFileSync(join(root, "products", "stale", "product.ts"), "export default {};\n");
    expect(listProducts(root)).toStrictEqual([sampleKey]);
  });

  it("build, and only the folder's name in logic.mjs changes the release ID", async () => {
    const before = await build(copyIn(oneRoot, "products"), oneKey);
    expect(before.manifest.releaseId).toBe(GOLDEN[oneKey]);
    const root = copyIn(oneRoot, "pdf", { productsFolder: "pdf" });
    const after = await build(root, oneKey);
    expect(after.manifest.releaseId).not.toBe(GOLDEN[oneKey]);
    const logic = (b: typeof before) => readFileSync(join(b.dir, "logic.mjs"), "utf8");
    expect(logic(after)).toBe(logic(before).replaceAll(`// products/${oneKey}/`, `// pdf/${oneKey}/`));
    expect(logic(after)).toContain(`// pdf/${oneKey}/logic.ts`);
  });

  it("run from the command line", () => {
    const root = copyIn(oneRoot, "pdf", { productsFolder: "pdf" });
    const { status, stdout, stderr } = illustrations(root, ["build-release", "--out", join(root, "out")]);
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(stdout).toMatch(/^Channel: none, plain names <clientKey>--<productKey> as main publishes \(no --channel\)\nBuilt sample-client--sample-one release [0-9a-f]{64}\n/);
    expect(illustrations(root, ["build-release", "nope"]).stderr).toMatch(/\(pdf\/nope\/product\.ts\)/);
  });

  it("are what vitest runs", () => {
    const root = copyIn(oneRoot, "pdf", { productsFolder: "pdf" });
    expect(illustrationsTestConfig({}, { root }).test?.include).toStrictEqual(["pdf/*/tests/**/*.test.ts"]);
    expect(illustrationsTestConfig({}, { root: copyIn(oneRoot, "products") }).test?.include).toStrictEqual(["products/*/tests/**/*.test.ts"]);
    // From the folder vitest runs in (this repository is not a client's).
    expect(illustrationsTestConfig().test?.include).toStrictEqual(["products/*/tests/**/*.test.ts"]);
    expect(() => illustrationsTestConfig({}, { root: tmpdir() })).toThrow(/is not an illustrations repository's root/);
  });
});

/* ---------- a repository that also holds screens ---------- */

const UI_CALL = "Illustration-innovators/client-sdk/.github/workflows";
const UI_VERSION = "0.4.0";

/** A complete repository with PDF products in pdf/, screens in ui/,
 *  contracts/, both toolkits' workflows and the UI toolkit's settings: the
 *  layout of the plan's combined repository. The UI toolkit is pinned in
 *  package.json, not installed. */
function combinedRepository(fence = true): string {
  const root = copyIn(sampleRoot, "pdf", { productsFolder: "pdf", ...(fence ? { contractsFolder: "contracts", importFence: true } : {}) });
  editPackage(root, (p) => {
    p.scripts = { typecheck: "npm run pdf:typecheck", test: "vitest run", "pdf:typecheck": "tsc", "pdf:test": "vitest run --project pdf", "ui:check-types": "tsc -p ui", "ui:test": "vitest run --project ui", ci: "npm run check", check: "npm run typecheck && npm test" };
    p.devDependencies = { [KIT_NAME]: KIT_VERSION, "@illustrata/client-sdk": UI_VERSION, vitest: "4.1.12" };
  });
  write(root, "package-lock.json", "{}");
  write(root, ".nvmrc", "22\n");
  write(root, ".gitignore", "node_modules/\ndist/\n.env\n");
  cpSync(join(kitRoot, ".gitattributes"), join(root, ".gitattributes"));
  write(root, "AGENTS.md", "# Client rules\n");
  write(root, `pdf/${sampleKey}/tests/design.test.ts`, `await designCaseSuite(repoRoot, "${sampleKey}", { print: [] });\n`);
  write(root, "tsconfig.json", JSON.stringify({ compilerOptions: { strict: true }, include: ["pdf", "contracts"] }));
  write(root, "illustrata.config.ts", "export default { tools: 'ui' };\n");
  write(root, "contracts/core.ts", "export const CLIENT = \"sample-carrier\";\n");
  write(root, "ui/tsconfig.base.json", "{}\n");
  write(root, "ui/shared/theme.css", "\n");
  write(root, "ui/illustration/calculator.manifest.json", "{}\n");
  write(root, "ui/illustration/src/index.ts", 'import { CLIENT } from "../../../contracts/core.ts";\nexport default CLIENT;\n');
  write(root, ".github/workflows/pdf-ci.yml", `name: PDF CI\non:\n  pull_request:\n  push:\n    branches:\n      - main\npermissions: {}\njobs:\n  ci:\n    uses: ${CLIENT_CI_WORKFLOW}@v${KIT_VERSION}\n    permissions:\n      contents: read\n    with:\n      typecheck-command: npm run pdf:typecheck\n      test-command: npm run pdf:test\n`);
  write(
    root,
    ".github/workflows/pdf-release.yml",
    `name: PDF Release\non:\n  push:\n    branches:\n      - main\n  workflow_dispatch:\npermissions: {}\njobs:\n  release:\n    if: vars.DEFINITION_PUBLISH_ENABLED == 'true'\n    uses: ${PUBLISH_WORKFLOW}@v${KIT_VERSION}\n    permissions:\n      contents: read\n      id-token: write\n    with:\n      role-arn: \${{ vars.DEFINITION_PUBLISH_ROLE_ARN }}\n      aws-region: \${{ vars.DEFINITION_AWS_REGION }}\n      bucket: \${{ vars.DEFINITION_BUCKET }}\n      typecheck-command: npm run pdf:typecheck\n      test-command: npm run pdf:test\n`,
  );
  write(root, ".github/workflows/ui-ci.yml", `name: UI CI\non:\n  push:\n    branches:\n      - main\n  pull_request:\npermissions:\n  contents: read\njobs:\n  ci:\n    uses: ${UI_CALL}/client-ci.yml@v${UI_VERSION}\n    permissions:\n      contents: read\n    with:\n      ci-command: npm run ui:ci\n`);
  write(
    root,
    ".github/workflows/ui-release.yml",
    `name: UI Release\non:\n  push:\n    branches:\n      - main\n  workflow_dispatch:\npermissions:\n  contents: read\njobs:\n  release-illustration:\n    if: vars.ILLUSTRATA_PUBLISH_ENABLED == 'true'\n    uses: ${UI_CALL}/publish-release.yml@v${UI_VERSION}\n    permissions:\n      contents: read\n      id-token: write\n    with:\n      role-arn: \${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}\n      aws-region: \${{ vars.ILLUSTRATA_AWS_REGION }}\n      bucket: \${{ vars.ILLUSTRATA_RELEASE_BUCKET }}\n      tool-dir: ui/illustration\n`,
  );
  syncRepository(root, true);
  return root;
}

const missing = async (root: string) => (await doctorChecks(root)).filter((r) => r.status === "missing").map((r) => r.message);

describe("a repository that also holds screens", () => {
  it("passes doctor, with or without the fence, and says how it is laid out", async () => {
    const root = combinedRepository();
    expect(await missing(root)).toStrictEqual([]);
    const results = await doctorChecks(root);
    expect(results).toContainEqual({ status: "info", message: "Products are in pdf/ (package.json's illustrata.productsFolder)" });
    expect(results).toContainEqual({ status: "ok", message: `pdf/${sampleKey} imports only from inside the import fence` });
    expect(await missing(combinedRepository(false))).toStrictEqual([]);
    const { status, stdout } = illustrations(root, ["doctor"]);
    expect(stdout).not.toMatch(/Missing/);
    expect(status).toBe(0);
    expect(illustrations(root, ["check-workflows"]).status).toBe(0);
  });

  it("notes an unknown illustrata key and products left in products/", async () => {
    const root = copyIn(oneRoot, "pdf", { productsFolder: "pdf", productFolder: "pdf" });
    write(root, "products/old/product.ts", "export default {};\n");
    const notes = (await doctorChecks(root)).filter((r) => r.status === "info").map((r) => r.message);
    expect(notes).toContain(`package.json's illustrata block has "productFolder", which this kit does not read (it reads sourceRepository, productsFolder, contractsFolder, importFence); a typo?`);
    expect(notes).toContain("products/ still has old/product.ts, which no command reads: the products are in pdf/");
  });

  it("reads the settings again when package.json changes", () => {
    const root = copyIn(oneRoot, "products", { contractsFolder: "shared" });
    expect(layoutProblems(root)).toStrictEqual([]);
    editPackage(root, (p) => (p.illustrata.contractsFolder = "Shared"));
    expect(layoutProblems(root)[0]).toMatch(/must be one lower-case folder name/);
  });

  it("notes a contracts folder that the fence does not use", async () => {
    const root = copyIn(oneRoot, "products", { contractsFolder: "contracts" });
    expect(await doctorChecks(root)).toContainEqual({ status: "info", message: 'illustrata.contractsFolder is contracts, but the import fence is off, so nothing is checked; set "importFence": true' });
  });
});

/* ---------- the import fence ---------- */

/** sample-one, whose logic.ts takes its year limit from `from` (a module
 *  that `file` holds), in `folder`. */
function oneImporting(folder: string, settings: Record<string, unknown>, file: string, from: string): string {
  const root = copyIn(oneRoot, folder, settings);
  write(root, file, "export const MAX_YEARS = 10;\n");
  edit(root, `${folder}/${oneKey}/logic.ts`, (t) => `import { MAX_YEARS } from "${from}";\n${t.replace("r.Years > 10", "r.Years > MAX_YEARS")}`);
  return root;
}
const FENCED = { productsFolder: "pdf", contractsFolder: "contracts", importFence: true };
const scan = (root: string) => fenceScan(root, join(root, "pdf", oneKey), repoLayout(root));

describe("the import fence", () => {
  it("is off by default: a product may import from anywhere in the repository, as before", async () => {
    const root = oneImporting("products", {}, "shared/limits.ts", "../../shared/limits.ts");
    expect(await importFenceProblems(root, oneKey)).toStrictEqual([]);
    expect((await build(root, oneKey)).manifest.releaseId).toMatch(/^[0-9a-f]{64}$/);
    expect(await doctorChecks(root)).not.toContainEqual(expect.objectContaining({ message: expect.stringMatching(/import fence/) }));
  });

  it("lets a product import from the contracts folder, and contracts from contracts", async () => {
    const root = oneImporting("pdf", FENCED, "contracts/limits.ts", "../../contracts/limits.ts");
    write(root, "contracts/core.ts", 'export { MAX_YEARS } from "./limits.ts";\nexport type { Shape } from "./types/shape.ts";\n');
    write(root, "contracts/types/shape.ts", "export interface Shape { years: number }\n");
    expect(await importFenceProblems(root, oneKey)).toStrictEqual([]);
    const built = await build(root, oneKey);
    expect(readFileSync(join(built.dir, "logic.mjs"), "utf8")).toContain("// contracts/limits.ts");
  });

  it("refuses another folder, in doctor and at the build", async () => {
    const root = oneImporting("pdf", FENCED, "shared/limits.ts", "../../shared/limits.ts");
    const problem = `pdf/${oneKey}/logic.ts: imports "../../shared/limits.ts" (shared/limits.ts), which is outside the product's folder and contracts/`;
    expect(await importFenceProblems(root, oneKey)).toStrictEqual([problem]);
    expect(await missing(root)).toContain(`${problem} (the import fence)`);
    await expect(build(root, oneKey)).rejects.toThrow(`pdf/${oneKey} imports from outside what the import fence allows (package.json's illustrata.importFence):\n${problem}`);
  });

  it("refuses another product, and a contracts folder the settings do not name", async () => {
    const root = oneImporting("pdf", { productsFolder: "pdf", importFence: true }, "contracts/limits.ts", "../../contracts/limits.ts");
    write(root, "pdf/other-product/logic.ts", "export const x = 1;\n");
    write(root, `pdf/${oneKey}/tests/x.test.ts`, 'import "../../other-product/logic.ts";\n');
    expect(await importFenceProblems(root, oneKey)).toStrictEqual([
      `pdf/${oneKey}/logic.ts: imports "../../contracts/limits.ts" (contracts/limits.ts), which is outside the product's folder`,
      `pdf/${oneKey}/tests/x.test.ts: imports "../../other-product/logic.ts" (pdf/other-product/logic.ts), which is outside the product's folder`,
    ]);
  });

  it("follows re-exports, links, workspace packages and chains through contracts, in every file of the product", async () => {
    const root = copyIn(oneRoot, "pdf", FENCED);
    editPackage(root, (p) => (p.dependencies = { "@acme/ui-shared": "*" }));
    write(root, "ui/shared/package.json", JSON.stringify({ name: "@acme/ui-shared", main: "index.ts" }));
    write(root, "ui/shared/index.ts", "export const SHARED = 1;\n");
    mkdirSync(join(root, "node_modules", "@acme"), { recursive: true });
    symlinkSync(join("..", "..", "ui", "shared"), join(root, "node_modules", "@acme", "ui-shared"), "dir");
    symlinkSync(join("..", "..", "ui", "shared"), join(root, "pdf", oneKey, "linked"), "dir");
    write(root, "contracts/c.ts", 'export * from "../ui/shared/index.ts";\n');
    write(root, `pdf/${oneKey}/review.ts`, 'export * as z from "../../ui/shared/index.ts";\n');
    write(root, `pdf/${oneKey}/tools/t.ts`, 'import { SHARED } from "@acme/ui-shared";\nimport "./../linked/index.ts";\nimport "../../../contracts/c.ts";\n');
    expect(await scan(root)).toStrictEqual([
      `contracts/c.ts: imports "../ui/shared/index.ts" (ui/shared/index.ts), but contracts/ imports only contracts/`,
      `pdf/${oneKey}/review.ts: imports "../../ui/shared/index.ts" (ui/shared/index.ts), which is outside the product's folder and contracts/`,
      `pdf/${oneKey}/tools/t.ts: imports "@acme/ui-shared" (ui/shared/index.ts), which is outside the product's folder and contracts/`,
      `pdf/${oneKey}/tools/t.ts: imports "./../linked/index.ts" (ui/shared/index.ts), which is outside the product's folder and contracts/`,
    ]);
  });

  it("holds contracts to plain data and types: no packages, not the kit, no Node built-ins", async () => {
    const root = copyIn(oneRoot, "pdf", FENCED);
    editPackage(root, (p) => (p.devDependencies = { vitest: "4.1.12" }));
    write(root, "contracts/core.ts", `import type { Model } from "${KIT_NAME}/types";\nimport { readFileSync } from "node:fs";\nimport "vitest";\nexport type M = Model;\nexport const f = readFileSync;\n`);
    expect(await scan(root)).toStrictEqual([
      `contracts/core.ts: imports "node:fs", but contracts/ is plain data and types: no packages or Node built-ins`,
      `contracts/core.ts: imports "vitest", but contracts/ is plain data and types: no packages or Node built-ins`,
      `contracts/core.ts: imports "${KIT_NAME}/types", but contracts/ is plain data and types: no packages or Node built-ins`,
    ]);
  });

  it("is kept at the build by what esbuild bundled into logic.mjs", async () => {
    const root = oneImporting("pdf", FENCED, "shared/limits.ts", "../../shared/limits.ts");
    const productDir = join(root, "pdf", oneKey);
    await expect(bundleLogic(productDir)).rejects.toThrow(`pdf/${oneKey}/logic.ts reaches files outside the product's folder and contracts/ (the import fence, package.json's illustrata.importFence):\nshared/limits.ts`);
    expect(fencedBundleInputs(root, productDir, repoLayout(root), ["shared/limits.ts", `pdf/${oneKey}/logic.ts`, "contracts/core.ts", "node_modules/x/index.js", "../outside.ts"])).toStrictEqual(["shared/limits.ts"]);
  });

  it("reads every kind of import as written, types only too", () => {
    expect(
      writtenImports(
        '/// <reference path="./g.d.ts" />\n/// <reference types="node" />\nimport a from "./a";\nimport type { B } from "../b";\nexport * from "./c";\nexport * as c2 from "./c2";\nconst d = await import("./d");\nconst e = require("./e");\ntype F = typeof import("./f");\nimport q = require("./q");\nexport type { X } from "./x";\nrequire.resolve("./h");\nimport(`./t`);\nimport(name);\nrequire(name);\nimport.meta.glob("./*.ts");\n',
      ).map((w) => w.specifier ?? `(${w.how})`),
    ).toStrictEqual(["./g.d.ts", "./a", "../b", "./c", "./c2", "./d", "./e", "./f", "./q", "./x", "./h", "./t", "(import(...))", "(require(...))", "(import.meta.glob(...))"]);
    expect([packageNameOf("@scope/name/sub"), packageNameOf("name/sub"), packageNameOf("name")]).toStrictEqual(["@scope/name", "name", "name"]);
  });

  it("allows the kit, Node's modules and listed packages, and refuses aliases, absolute paths and imports it cannot follow", async () => {
    const root = copyIn(oneRoot, "pdf", FENCED);
    editPackage(root, (p) => (p.devDependencies = { vitest: "4.1.12" }));
    // Installed, as npm ci would.
    symlinkSync(join(kitRoot, "node_modules", "vitest"), join(root, "node_modules", "vitest"), "dir");
    write(
      root,
      `pdf/${oneKey}/tests/a.test.ts`,
      [
        'import { describe } from "vitest";',
        'import { readFileSync } from "node:fs";',
        'import { join } from "path";',
        `import { loadProduct } from "${KIT_NAME}/testing";`,
        'import type { X } from "@contracts/core";',
        'import "left-pad";',
        'import "/abs/path.ts";',
        "const name = 'x';",
        "await import(name);",
      ].join("\n"),
    );
    expect(await scan(root)).toStrictEqual([
      `pdf/${oneKey}/tests/a.test.ts: imports "left-pad", which is not a package package.json lists (path aliases are not allowed)`,
      `pdf/${oneKey}/tests/a.test.ts: imports "/abs/path.ts", an absolute path; import relative to the file, from inside the fence`,
      `pdf/${oneKey}/tests/a.test.ts: imports "@contracts/core", which is not a package package.json lists (path aliases are not allowed)`,
      `pdf/${oneKey}/tests/a.test.ts: uses import(...) with anything but literal text, which no check can follow`,
    ]);
  });

  it("refuses the screens' packages, listed or not, and a listed package that does not resolve", async () => {
    const root = copyIn(oneRoot, "pdf", FENCED);
    editPackage(root, (p) => (p.dependencies = { react: "19.0.0", "left-pad": "1.0.0" }));
    write(root, `pdf/${oneKey}/tools/a.ts`, 'import "react";\nimport "react-dom/client";\nimport type { X } from "@illustrata/client-sdk/contract";\nimport "left-pad";\nimport type { Y } from "left-pad/types";\n');
    write(root, `pdf/${oneKey}/tools/b.ts`, `import "${KIT_NAME}/dist/release.js";\n`);
    const screens = "but PDF products never import the screens' packages (react, react-dom, @illustrata/client-sdk)";
    const unresolved = "which does not resolve from here (not installed, or a path its package's exports do not offer); run npm ci";
    expect(await scan(root)).toStrictEqual([
      `pdf/${oneKey}/tools/a.ts: imports "react", ${screens}`,
      `pdf/${oneKey}/tools/a.ts: imports "react-dom/client", ${screens}`,
      `pdf/${oneKey}/tools/a.ts: imports "left-pad", ${unresolved}`,
      `pdf/${oneKey}/tools/a.ts: imports "@illustrata/client-sdk/contract", ${screens}`,
      `pdf/${oneKey}/tools/a.ts: imports "left-pad/types", ${unresolved}`,
      `pdf/${oneKey}/tools/b.ts: imports "${KIT_NAME}/dist/release.js", ${unresolved}`,
    ]);
  });

  it("refuses import.meta.glob however its callee is wrapped, with a message of its own", async () => {
    const root = copyIn(oneRoot, "pdf", FENCED);
    write(root, `pdf/${oneKey}/tools/g.ts`, 'export const a = import.meta.glob("./*.ts");\nexport const b = (import.meta as any).glob("./*.ts");\nexport const c = (import.meta satisfies object as any).glob("./*.ts");\nexport const d = (<any>import.meta)!.glob("./*.ts");\n');
    const glob = `pdf/${oneKey}/tools/g.ts: uses import.meta.glob(...), which reads files by a pattern no check can follow; import each file by name`;
    expect(await scan(root)).toStrictEqual([glob]);
    expect(writtenImports(readFileSync(join(root, "pdf", oneKey, "tools", "g.ts"), "utf8")).length).toBe(4);
  });

  it("would pass the made-up samples as they are", async () => {
    for (const [sample, key] of [[sampleRoot, sampleKey], [oneRoot, oneKey]] as const) {
      const root = copyIn(sample, "products", { importFence: true });
      editPackage(root, (p) => (p.devDependencies = { vitest: "4.1.12" }));
      expect(await importFenceProblems(root, key)).toStrictEqual([]);
    }
  });
});
