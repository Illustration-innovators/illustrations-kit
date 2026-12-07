/* Loading the products' TypeScript from the command line, on every Node
   version the kit supports: tsx, from the kit's own dependencies. Node's
   type stripping is not relied on (it is off by default before 22.18). */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

let registered = false;

/** Makes import() load .ts files, with the repository's tsconfig.json
 *  whatever the current folder is. */
export async function registerTypeScript(repoRoot: string): Promise<void> {
  if (registered) return;
  registered = true;
  const { register } = await import("tsx/esm/api");
  const tsconfig = join(repoRoot, "tsconfig.json");
  register({ tsconfig: existsSync(tsconfig) ? tsconfig : false });
}

/** Runs a TypeScript file in its own process, as `tsx <file>` would. */
export function runTypeScript(repoRoot: string, file: string): void {
  execFileSync(process.execPath, [createRequire(import.meta.url).resolve("tsx/cli"), file], { cwd: repoRoot, stdio: "inherit" });
}
