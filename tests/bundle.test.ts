/* What goes into a logic.mjs from the kit, and how it is labelled
   (src/bundle.ts); and the release IDs of the samples, pinned.

   The bundles are made from dist/, as in a client repository. A copy of the
   package is made here from the same files npm packs; pack.test.ts does it
   with npm. */

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { build } from "esbuild";
import { MAPPING_MODULES } from "../src/bundle.ts";
import { buildRelease, bundleLogic } from "../src/release.ts";
import { GOLDEN } from "./golden.ts";
import { kitRoot, LOCAL_ENV, projectCopy, SOURCE_REPOSITORY } from "./helpers.ts";
import { oneKey, oneRoot, runsKey, runsRoot, sampleKey, sampleRoot } from "./sample-product.ts";

const dirs: string[] = [];
const keep = (dir: string) => {
  dirs.push(dir);
  return dir;
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("the release IDs", () => {
  it.each([
    [sampleKey, sampleRoot],
    [oneKey, oneRoot],
    [runsKey, runsRoot],
  ])("%s is the pinned one", async (productKey, repoRoot) => {
    const built = await buildRelease({ repoRoot, productKey, outRoot: keep(mkdtempSync(join(tmpdir(), "illustrations-golden-"))), sourceRepository: SOURCE_REPOSITORY, sourceCommit: null });
    expect(built.manifest.releaseId).toBe(GOLDEN[productKey]);
  });

  it("are the same whether num and design are bundled from dist/ or from their source", async () => {
    // dist/ is what clients bundle; src/ is what is read and reviewed.
    const plain = async (file: (name: string) => string) =>
      (
        await build({
          stdin: { contents: MAPPING_MODULES.map((m) => `export * from ${JSON.stringify(file(m))};`).join("\n"), resolveDir: kitRoot },
          absWorkingDir: kitRoot, bundle: true, write: false, format: "esm", platform: "neutral", target: "es2022", charset: "utf8", legalComments: "none",
        })
      ).outputFiles[0]!.text.replace(/^\/\/ .*\n/gm, "");
    expect(await plain((m) => join(kitRoot, "dist", `${m}.js`))).toBe(await plain((m) => join(kitRoot, "src", `${m}.ts`)));
  });
});

describe("esbuild", () => {
  it("is refused at any other version than the kit's, which could change every release ID", async () => {
    vi.resetModules();
    vi.doMock("esbuild", async (original) => ({ ...(await original<typeof import("esbuild")>()), version: "0.28.3" }));
    try {
      const other = await import("../src/release.ts");
      await expect(other.bundleLogic(join(oneRoot, "products", oneKey))).rejects.toThrow(/^The kit needs esbuild 0\.28\.2 and got 0\.28\.3/);
    } finally {
      vi.doUnmock("esbuild");
      vi.resetModules();
    }
  });
});

/* ---------- where the kit is installed ---------- */

const labels = (code: string) => code.split("\n").filter((line) => line.startsWith("// "));
const LABELS = ["cv-inputs.ts", "kit/design.ts", "kit/num.ts", "data.ts", "version.ts", "logic.ts"].map((f) => `// ${f.startsWith("kit/") ? f : `products/${sampleKey}/${f}`}`);

/** The kit's installed files, with its dependencies linked from this
 *  checkout, at `target`. */
function installKit(target: string) {
  mkdirSync(target, { recursive: true });
  for (const part of ["bin", "dist", "docs", "typst", "package.json"]) cpSync(join(kitRoot, part), join(target, part), { recursive: true });
  symlinkSync(join(kitRoot, "node_modules"), join(target, "node_modules"), "dir");
}

/** The release ID a kit's command line builds for a project. */
const idBuiltBy = (kit: string, cwd: string) =>
  /release ([a-f0-9]{64})/.exec(execFileSync(process.execPath, [join(kit, "bin", "illustrations.mjs"), "build-release", "--skip-design-print"], { cwd, encoding: "utf8", env: { ...process.env, ...LOCAL_ENV } }))?.[1];

describe("the kit's modules in logic.mjs", () => {
  it("are num and design, labelled kit/<name>.ts", async () => {
    expect(labels(await bundleLogic(join(sampleRoot, "products", sampleKey)))).toStrictEqual(LABELS);
  });

  it("give the pinned release ID with the kit installed in the project, in a folder above it, and linked from elsewhere", () => {
    // In the project's own node_modules.
    const installed = projectCopy(sampleRoot);
    keep(installed);
    rmSync(join(installed, "node_modules"), { recursive: true });
    const own = join(installed, "node_modules", "@illustrata", "illustrations-kit");
    installKit(own);
    expect(idBuiltBy(own, installed)).toBe(GOLDEN[sampleKey]);

    // Hoisted: the project is a workspace of a larger repository.
    const workspace = keep(mkdtempSync(join(tmpdir(), "illustrations-workspace-")));
    const member = join(workspace, "packages", "client");
    mkdirSync(dirname(member), { recursive: true });
    cpSync(installed, member, { recursive: true, filter: (from) => !from.startsWith(join(installed, "node_modules")) });
    const hoisted = join(workspace, "node_modules", "@illustrata", "illustrations-kit");
    installKit(hoisted);
    expect(idBuiltBy(hoisted, member)).toBe(GOLDEN[sampleKey]);

    // Linked (npm link): a checkout elsewhere, under a folder name with a space and an accent.
    const checkout = join(keep(mkdtempSync(join(tmpdir(), "illustrations-link-"))), "mon dépôt");
    installKit(checkout);
    rmSync(join(installed, "node_modules", "@illustrata"), { recursive: true });
    mkdirSync(join(installed, "node_modules", "@illustrata"));
    symlinkSync(checkout, own, "dir");
    expect(idBuiltBy(own, installed)).toBe(GOLDEN[sampleKey]);
  });

  it("give the same bundle for a project reached through a link", async () => {
    const project = keep(projectCopy(sampleRoot));
    const link = join(keep(mkdtempSync(join(tmpdir(), "illustrations-root-link-"))), "link");
    symlinkSync(project, link, "dir");
    expect(await bundleLogic(join(link, "products", sampleKey))).toBe(await bundleLogic(join(sampleRoot, "products", sampleKey)));
  });
});

describe("the build refuses a logic.mjs that reaches", () => {
  /** Bundles the small sample with these lines at the top of its logic.ts. */
  async function bundleWith(lines: string, prepare: (project: string) => void = () => {}) {
    const project = keep(projectCopy(oneRoot));
    prepare(project);
    const logic = join(project, "products", oneKey, "logic.ts");
    writeFileSync(logic, `${lines}\n${readFileSync(logic, "utf8")}`);
    return bundleLogic(join(project, "products", oneKey));
  }
  const only = "mapping code may import only @illustrata/illustrations-kit/num and @illustrata/illustrations-kit/design from the kit";

  it.each(["review", "review-inputs", "placeholders", "testing", "testing/design", "vitest", "package.json"])("the kit's %s entry, naming the file and line", async (entry) => {
    await expect(bundleWith(`import * as x from "@illustrata/illustrations-kit/${entry}";\nexport const y = x;`)).rejects.toThrow(
      new RegExp(`products/sample-one/logic\\.ts:1:\\d+: ERROR: .*${only.replace(/[/.]/g, "\\$&")}`),
    );
  });

  it("another kit module by its path", async () => {
    await expect(bundleWith('import { isObject as o } from "../../node_modules/@illustrata/illustrations-kit/dist/json.js";\nexport const y = o;')).rejects.toThrow(
      "@illustrata/illustrations-kit's json (imported by products/sample-one/logic.ts): mapping code may use only @illustrata/illustrations-kit/num and @illustrata/illustrations-kit/design",
    );
  });

  it("an npm package, installed in the project or above it", async () => {
    const left = (project: string) => {
      mkdirSync(join(project, "node_modules", "left"), { recursive: true });
      writeFileSync(join(project, "node_modules", "left", "package.json"), '{ "name": "left", "type": "module", "exports": "./index.js" }');
      writeFileSync(join(project, "node_modules", "left", "index.js"), "export const left = 1;\n");
    };
    await expect(bundleWith('import { left } from "left";\nexport const y = left;', left)).rejects.toThrow(
      "products/sample-one/logic.ts reaches files that may not go into logic.mjs:\nnode_modules/left/index.js (imported by products/sample-one/logic.ts): mapping code may not use an npm package",
    );
  });

  it("a file outside the repository, also through a link inside it", async () => {
    const outside = join(realpathSync(keep(mkdtempSync(join(tmpdir(), "illustrations-outside-")))), "rates.ts");
    writeFileSync(outside, "export const rates = 1;\n");
    await expect(bundleWith(`import { rates } from ${JSON.stringify(outside)};\nexport const y = rates;`)).rejects.toThrow(/rates\.ts \(imported by products\/sample-one\/logic\.ts\): is not a file of this repository/);
    await expect(bundleWith('import { rates } from "./rates.ts";\nexport const y = rates;', (project) => symlinkSync(outside, join(project, "products", oneKey, "rates.ts")))).rejects.toThrow(/is not a file of this repository/);
  });

  it("the kit by import() or require(), or through a module that is: esbuild would write the kit's path into the code", async () => {
    const message = /^logic\.mjs holds the path of the kit's num \(.*dist\/num\.js\), so its release ID would depend on where the kit is installed\. Mapping code must use import statements only/;
    const dynamic = 'export const y = () => import("@illustrata/illustrations-kit/num");';
    // Linked, as every project here.
    await expect(bundleWith(dynamic)).rejects.toThrow(message);
    await expect(bundleWith('export const y = require("@illustrata/illustrations-kit/num");')).rejects.toThrow(message);
    await expect(bundleWith('export const y = () => import("./lazy.ts");', (project) => writeFileSync(join(project, "products", oneKey, "lazy.ts"), 'export { usDate } from "@illustrata/illustrations-kit/num";\n'))).rejects.toThrow(message);
    // Copied into the project's node_modules, by that kit's own command line.
    const project = keep(projectCopy(oneRoot));
    rmSync(join(project, "node_modules"), { recursive: true });
    const kit = join(project, "node_modules", "@illustrata", "illustrations-kit");
    installKit(kit);
    const logic = join(project, "products", oneKey, "logic.ts");
    writeFileSync(logic, `${dynamic}\n${readFileSync(logic, "utf8")}`);
    const { status, stderr } = spawnSync(process.execPath, [join(kit, "bin", "illustrations.mjs"), "build-release"], { cwd: project, encoding: "utf8", env: { ...process.env, ...LOCAL_ENV } });
    expect(status).toBe(1);
    expect(stderr).toMatch(/^logic\.mjs holds the path of the kit's num \(node_modules\/@illustrata\/illustrations-kit\/dist\/num\.js\)/m);
  });

  it("another copy of the kit than the one running", async () => {
    await expect(
      bundleWith("", (project) => {
        const kit = join(project, "node_modules", "@illustrata", "illustrations-kit");
        renameSync(kit, `${kit}-link`);
        installKit(kit);
      }),
    ).rejects.toThrow(/node_modules\/@illustrata\/illustrations-kit\/dist\/num\.js \(imported by products\/sample-one\/logic\.ts\): a different copy of the kit from the one running/);
  });

  it("but not for types imported from the kit, with or without import type", async () => {
    const plain = await bundleWith("");
    expect(await bundleWith('import { type Answer } from "@illustrata/illustrations-kit/types";\nexport type Y = Answer;')).toBe(plain);
  });
});
