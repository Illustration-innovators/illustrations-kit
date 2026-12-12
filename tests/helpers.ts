/* Test support shared by the kit's tests. */

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The kit's repository. */
export const kitRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** A deep copy, for tests that change a fixture. */
export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export const SOURCE_REPOSITORY = "sample-org/sample-illustrations";

/** A temporary client repository holding a sample's products, with this kit
 *  linked into its node_modules. The caller removes it. */
export function projectCopy(sampleRoot: string): string {
  const root = mkdtempSync(join(tmpdir(), "illustrations-project-"));
  cpSync(join(sampleRoot, "products"), join(root, "products"), { recursive: true });
  writeFileSync(join(root, "package.json"), `${JSON.stringify({ type: "module", illustrata: { sourceRepository: SOURCE_REPOSITORY } }, null, 2)}\n`);
  mkdirSync(join(root, "node_modules", "@illustrata"), { recursive: true });
  symlinkSync(kitRoot, join(root, "node_modules", "@illustrata", "illustrations-kit"), "dir");
  return root;
}

/** Not GitHub Actions, whatever the tests themselves run in. */
export const LOCAL_ENV = { GITHUB_ACTIONS: "", GITHUB_SHA: "", GITHUB_REPOSITORY: "", GITHUB_REF: "" };

/** Runs the built command line, as `npx --no-install illustrations` would. */
export function illustrations(cwd: string, args: string[], env: Record<string, string> = LOCAL_ENV): { status: number | null; stdout: string; stderr: string } {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(kitRoot, "bin", "illustrations.mjs"), ...args], { cwd, encoding: "utf8", env: { ...process.env, ...env } });
  return { status, stdout, stderr };
}
