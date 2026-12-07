/* A client repository with the kit installed by npm from the packed
   package, as clients install it: the commands, the vitest preset, the types
   and the pinned release ID. A file missing from package.json "files", an
   export or a dependency fails here. Needs Typst 0.15.1 and npm's registry
   or cache. */

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CLIENT_CI_WORKFLOW, KIT_NAME, KIT_VERSION, PUBLISH_WORKFLOW } from "../src/package.ts";
import { GOLDEN } from "./golden.ts";
import { kitRoot, LOCAL_ENV, SOURCE_REPOSITORY } from "./helpers.ts";
import { sampleKey, sampleRoot } from "./sample-product.ts";

const kit = JSON.parse(readFileSync(join(kitRoot, "package.json"), "utf8")) as { exports: Record<string, unknown>; devDependencies: Record<string, string>; dependencies: Record<string, string> };

let dir = "";
let client = "";
let packed: string[] = [];

const npm = (cwd: string, ...args: string[]) => execFileSync("npm", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...LOCAL_ENV } });
const write = (path: string, text: string) => {
  mkdirSync(join(client, path, ".."), { recursive: true });
  writeFileSync(join(client, path), text);
};
/** Runs a program of the client repository and fails with its output. */
function run(command: string, ...args: string[]): string {
  const { status, stdout, stderr } = spawnSync(join(client, "node_modules", ".bin", command), args, { cwd: client, encoding: "utf8", env: { ...process.env, ...LOCAL_ENV, VITEST: "", NODE_ENV: "" } });
  expect(status, `${command} ${args.join(" ")}\n${stdout}${stderr}`).toBe(0);
  return stdout;
}
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Pat Builder", "-c", "user.email=pat@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: client, encoding: "utf8" });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "illustrations-pack-"));
  client = join(dir, "client");
  // --ignore-scripts: dist/ is built before the tests, and other tests read it now.
  const [tarball] = JSON.parse(npm(kitRoot, "pack", "--json", "--ignore-scripts", "--pack-destination", dir)) as { filename: string; files: { path: string }[] }[];
  packed = tarball!.files.map((f) => f.path);

  cpSync(join(sampleRoot, "products"), join(client, "products"), { recursive: true });
  const pkg = {
    name: "client-illustrations",
    private: true,
    type: "module",
    illustrata: { sourceRepository: SOURCE_REPOSITORY },
    scripts: { typecheck: "tsc -p tsconfig.json --noEmit", test: "vitest run" },
    devDependencies: { [KIT_NAME]: `file:../${tarball!.filename}`, "@types/node": kit.devDependencies["@types/node"], typescript: kit.dependencies.typescript, vitest: kit.devDependencies.vitest },
  };
  write("package.json", JSON.stringify(pkg, null, 2));
  // --legacy-peer-deps: npm 10 (Node 22's) fails on vitest 4's peer
  // dependencies when there is no lockfile. Clients have one.
  npm(client, "install", "--legacy-peer-deps", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund");
  // As it is once the version is on npm.
  write("package.json", JSON.stringify({ ...pkg, devDependencies: { ...pkg.devDependencies, [KIT_NAME]: KIT_VERSION } }, null, 2));

  write("tsconfig.json", JSON.stringify({ compilerOptions: { target: "ES2022", lib: ["ES2022"], module: "ESNext", moduleResolution: "Bundler", strict: true, verbatimModuleSyntax: true, allowImportingTsExtensions: true, noEmit: true, skipLibCheck: true, types: ["node"] }, include: ["products", "vitest.config.ts"] }));
  write("vitest.config.ts", `import { illustrationsTestConfig } from "${KIT_NAME}/vitest";\n\nexport default illustrationsTestConfig();\n`);
  write(
    `products/${sampleKey}/tests/cases.test.ts`,
    `import { expect, it } from "vitest";
import { buildRelease, checkModel, findProjectRoot, loadProduct, loadSourceLogic, productDirFor, readGolden, runSavedCase } from "${KIT_NAME}/testing";
import logic from "../logic.ts";
import product from "../product.ts";

const repoRoot = findProjectRoot(import.meta.url);

it("loads the product as the same modules the tests import", async () => {
  expect(await loadProduct(repoRoot, "${sampleKey}")).toBe(product);
  expect(await loadSourceLogic(repoRoot, "${sampleKey}")).toBe(logic);
});

it("gives the approved model, and the pinned release", async () => {
  const dir = productDirFor(repoRoot, "${sampleKey}");
  const model = runSavedCase(product, logic, "illustrate", dir, "single", "2026-12-07");
  expect(model).toStrictEqual(readGolden(dir, "single"));
  expect(checkModel(product, "illustrate", model)).toStrictEqual([]);
  const built = await buildRelease({ repoRoot, productKey: "${sampleKey}", sourceRepository: "a/b", sourceCommit: null });
  expect(built.manifest.releaseId).toBe("${GOLDEN[sampleKey]}");
});
`,
  );
  write(`products/${sampleKey}/tests/design.test.ts`, `import { findProjectRoot } from "${KIT_NAME}/testing";\nimport { designCaseSuite } from "${KIT_NAME}/testing/design";\n\nawait designCaseSuite(findProjectRoot(import.meta.url), "${sampleKey}", { print: ["single"] });\n`);
  for (const file of [".gitattributes", ".nvmrc"]) cpSync(join(kitRoot, file), join(client, file));
  write(".gitignore", "node_modules/\ndist/\n.env\n");
  write("AGENTS.md", "# Client rules\n");
  // At an older tag, for sync to update.
  write(".github/workflows/ci.yml", `on:\n  pull_request:\n  push:\n    branches:\n      - main\npermissions: {}\njobs:\n  ci:\n    uses: ${CLIENT_CI_WORKFLOW}@v0.0.1\n    permissions:\n      contents: read\n`);
  write(
    ".github/workflows/release.yml",
    `on:\n  push:\n    branches:\n      - main\n  workflow_dispatch:\npermissions: {}\njobs:\n  release:\n    if: vars.DEFINITION_PUBLISH_ENABLED == 'true'\n    uses: ${PUBLISH_WORKFLOW}@v0.0.1\n    permissions:\n      contents: read\n      id-token: write\n    with:\n      role-arn: \${{ vars.DEFINITION_PUBLISH_ROLE_ARN }}\n      aws-region: \${{ vars.DEFINITION_AWS_REGION }}\n      bucket: \${{ vars.DEFINITION_BUCKET }}\n`,
  );
}, 300_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the packed kit in a client repository", () => {
  it("holds what clients use and nothing else of this repository", () => {
    for (const path of ["bin/illustrations.mjs", "dist/cli.js", "scripts/install-typst.sh", "typst/review.typ", "docs/AGENTS_SHARED.md", "README.md", "package.json"]) expect(packed).toContain(path);
    expect(packed.filter((p) => !/^(bin|dist|docs|typst)\/|^scripts\/install-typst\.sh$|^(README|CHANGELOG)\.md$|^package\.json$/.test(p))).toStrictEqual([]);
    for (const [entry, target] of Object.entries(kit.exports)) for (const path of typeof target === "string" ? [target] : Object.values(target as Record<string, string>)) expect(packed, entry).toContain(path.slice(2));
  });

  it("syncs, then passes check-workflows, template-guard and doctor", () => {
    expect(run("illustrations", "sync")).toMatch(/ci\.yml: .*\n.*release\.yml: .*\nAGENTS\.md: added/);
    run("illustrations", "sync", "--strict");
    run("illustrations", "check-workflows");
    run("illustrations", "template-guard");
    expect(run("illustrations", "doctor")).not.toMatch(/Missing/);
  });

  it("approves the same models and page text, prints, and runs a tool", () => {
    git("init", "--quiet");
    git("add", "-A");
    git("commit", "--quiet", "-m", "first");
    run("illustrations", "approve-fixtures");
    run("illustrations", "approve-pages");
    expect(git("status", "--porcelain")).toBe("");
    expect(run("illustrations", "print", "single", "--design")).toMatch(/single\.design\.illustration\.pdf/);
    expect(run("illustrations", "tool", "hello")).toMatch(/em dash: true/);
  });

  it("builds the pinned release, design mode printed, which verifies and can be published", () => {
    const out = run("illustrations", "build-release");
    expect(out).toContain(`release ${GOLDEN[sampleKey]}`);
    expect(out).toMatch(/design mode printed: joint \(1 pages/);
    const releases = join(client, "dist", "releases");
    run("illustrations", "verify-release", join(releases, "sample-carrier--sample-document", GOLDEN[sampleKey]!));
    expect(run("illustrations", "publish", releases, "--check")).toMatch(/can be published \(source commit [a-f0-9]{40}\)/);
  });

  it("passes the type check and its products' tests with the vitest preset", () => {
    run("tsc", "-p", "tsconfig.json", "--noEmit");
    run("vitest", "run");
  });
});
