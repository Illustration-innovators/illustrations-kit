/* The project: the client's illustrations repository, whose products are
   in products/<key>/ (or the folder illustrata.productsFolder names,
   src/layout.ts). Its root is the folder with the package.json that
   names the repository:

     "illustrata": { "sourceRepository": "<owner>/<name>" }

   The command line uses the nearest such folder at or above the current
   one, or exactly the folder given with --root. Library functions take the
   root. Nothing here depends on where the kit is installed. */

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isObject } from "./json.ts";

const EXAMPLE = '"illustrata": { "sourceRepository": "<owner>/<name>" }';

/** package.json's contents, or null when the folder has none. */
export function readPackageJson(dir: string): Record<string, unknown> | null {
  const path = join(dir, "package.json");
  if (!existsSync(path)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(`${path} is not JSON`);
  }
  return isObject(parsed) ? parsed : {};
}

/** True when the folder's package.json has illustrata.sourceRepository. */
function isProjectRoot(dir: string): boolean {
  const illustrata = readPackageJson(dir)?.illustrata;
  return isObject(illustrata) && Object.hasOwn(illustrata, "sourceRepository");
}

/** The project root at or above a folder, or a file's URL (import.meta.url),
 *  as a real path, so that a link or another spelling of the same folder
 *  gives the same root. */
export function findProjectRoot(from: string = process.cwd()): string {
  const start = from.startsWith("file:") ? dirname(fileURLToPath(from)) : resolve(from);
  let dir = realpathSync.native(start);
  for (;;) {
    if (isProjectRoot(dir)) return dir;
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(`${start} is not in an illustrations repository: no package.json there or above it has ${EXAMPLE}. Run the command inside the repository, or pass --root <folder>.`);
    }
    dir = parent;
  }
}

/** The root given with --root: that folder exactly, never one above it. */
export function projectRootAt(dir: string): string {
  const root = resolve(dir);
  if (!existsSync(root)) throw new Error(`--root ${dir}: there is no such folder`);
  if (!isProjectRoot(root)) throw new Error(`--root ${dir}: its package.json needs ${EXAMPLE}`);
  return realpathSync.native(root);
}

/** illustrata.sourceRepository from the project's package.json. */
export function sourceRepositoryOf(repoRoot: string): string {
  const illustrata = readPackageJson(repoRoot)?.illustrata;
  const repo = isObject(illustrata) ? illustrata.sourceRepository : undefined;
  if (typeof repo !== "string" || !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo)) {
    throw new Error(`package.json needs ${EXAMPLE}`);
  }
  return repo;
}
