/* Where a repository keeps its products, and which folders a product may
   import from. Read from the illustrata block of the repository's
   package.json, next to sourceRepository:

     "illustrata": {
       "sourceRepository": "<owner>/<name>",
       "productsFolder": "pdf",
       "contractsFolder": "contracts",
       "importFence": true
     }

   All three are optional. Left out, a repository is laid out as it always
   was: products in products/<key>/, and no import fence. A repository that
   also holds client screens (a combined repository) names its PDF folder
   "pdf" and turns the fence on.

   - productsFolder: one lower-case folder name at the repository's root,
     not ui, contracts, node_modules or dist. Renaming it changes every
     release ID: esbuild writes each bundled file's path, from the root,
     into logic.mjs.
   - contractsFolder: a lower-case folder at the root a product may import
     from when the fence is on (plain data and types shared with the
     screens). Not the products folder, products, ui, node_modules or dist,
     and never a folder with a calculator.manifest.json or a product.ts
     anywhere in it.
   - importFence: src/import-fence.ts. Off by default, so a repository that
     does not ask for it is checked as before.

   No package.json (the kit's own samples) is the default layout. */

import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { isObject } from "./json.ts";
import { readPackageJson } from "./root.ts";

export const DEFAULT_PRODUCTS_FOLDER = "products";

export interface RepoLayout {
  /** The folder at the root that holds products/<key>/: "products" unless
   *  package.json names another. */
  productsFolder: string;
  /** The folder of shared contracts, or null when none is named. */
  contractsFolder: string | null;
  /** True when package.json turns the import fence on. */
  importFence: boolean;
}

/** One lower-case folder name, not a path: bundleLogic finds the
 *  repository two levels above a product's folder, and a name that differs
 *  only in letter case would be one folder on macOS and two on Linux. */
const FOLDER = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;
/** Names neither folder may have. */
const RESERVED = new Set(["node_modules", "dist"]);
/** The screens' folder and the contracts' default name: never products. */
const NOT_PRODUCTS = new Set(["ui", "contracts"]);
/** The screens' folder and the products' default name: never contracts. */
const NOT_CONTRACTS = new Set(["ui", DEFAULT_PRODUCTS_FOLDER]);

function folderProblem(key: string, value: unknown): string | null {
  if (typeof value !== "string" || !FOLDER.test(value) || value.includes("..")) {
    return `package.json's illustrata.${key} must be one lower-case folder name at the repository's root, such as "pdf" (got ${JSON.stringify(value)})`;
  }
  if (RESERVED.has(value)) return `package.json's illustrata.${key} may not be ${value}`;
  return null;
}

/** The first file under a folder (node_modules left out) that shows it
 *  holds screens (calculator.manifest.json) or products (product.ts), as
 *  a path from the root; null when there is none. */
function foreignFileUnder(repoRoot: string, folder: string): string | null {
  const walk = (dir: string): string | null => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name === "node_modules") continue;
      const path = join(dir, e.name);
      if (e.isFile() && (e.name === "calculator.manifest.json" || e.name === "product.ts")) return path;
      if (e.isDirectory()) {
        const found = walk(path);
        if (found) return found;
      }
    }
    return null;
  };
  const found = walk(join(repoRoot, folder));
  return found === null ? null : relative(repoRoot, found).split(sep).join("/");
}

/** The layout's problems, by root and package.json's text: a command
 *  asks for the layout many times, and the contracts folder is walked
 *  once. */
const checked = new Map<string, { text: string; problems: string[] }>();

/** The layout's problems: an empty list when the settings are usable. */
export function layoutProblems(repoRoot: string): string[] {
  const text = JSON.stringify(readPackageJson(repoRoot)?.illustrata ?? null);
  const cached = checked.get(repoRoot);
  if (cached?.text === text) return [...cached.problems];
  const problems = uncachedLayoutProblems(repoRoot);
  checked.set(repoRoot, { text, problems });
  return [...problems];
}

/** The keys of the illustrata block this kit reads. */
export const ILLUSTRATA_KEYS: readonly string[] = ["sourceRepository", "productsFolder", "contractsFolder", "importFence"];

/** Keys of the illustrata block this kit does not read (a typo, most
 *  likely: "productFolder"). */
export function unknownIllustrataKeys(repoRoot: string): string[] {
  const illustrata = readPackageJson(repoRoot)?.illustrata;
  return isObject(illustrata) ? Object.keys(illustrata).filter((k) => !ILLUSTRATA_KEYS.includes(k)) : [];
}

function uncachedLayoutProblems(repoRoot: string): string[] {
  const illustrata = readPackageJson(repoRoot)?.illustrata;
  if (!isObject(illustrata)) return [];
  const out: string[] = [];
  const { productsFolder, contractsFolder, importFence } = illustrata;
  if (productsFolder !== undefined) {
    const p = folderProblem("productsFolder", productsFolder);
    if (p) out.push(p);
    else if (NOT_PRODUCTS.has(productsFolder as string)) out.push(`package.json's illustrata.productsFolder may not be ${productsFolder as string}: that name is for ${productsFolder === "ui" ? "the screens" : "the contracts"}; use "pdf"`);
  }
  if (contractsFolder !== undefined) {
    const p = folderProblem("contractsFolder", contractsFolder);
    const folder = contractsFolder as string;
    if (p) out.push(p);
    else if (folder === (productsFolder ?? DEFAULT_PRODUCTS_FOLDER)) out.push("package.json's illustrata.contractsFolder must not be the products folder");
    else if (NOT_CONTRACTS.has(folder)) out.push(`package.json's illustrata.contractsFolder may not be ${folder}: that name is for ${folder === "ui" ? "the screens" : "the products"}; use "contracts"`);
    else {
      const foreign = foreignFileUnder(repoRoot, folder);
      if (foreign !== null) out.push(`package.json's illustrata.contractsFolder is ${folder}, but ${foreign} is in it: the contracts folder holds plain data and types, never screens (calculator.manifest.json) or products (product.ts)`);
    }
  }
  if (importFence !== undefined && typeof importFence !== "boolean") out.push(`package.json's illustrata.importFence must be true or false (got ${JSON.stringify(importFence)})`);
  return out;
}

/** The repository's layout. Throws when package.json's settings are not
 *  usable, rather than fall back to a folder the repository did not mean. */
export function repoLayout(repoRoot: string): RepoLayout {
  const problems = layoutProblems(repoRoot);
  if (problems.length) throw new Error(problems.join("\n"));
  const illustrata = readPackageJson(repoRoot)?.illustrata;
  const settings = isObject(illustrata) ? illustrata : {};
  return {
    productsFolder: typeof settings.productsFolder === "string" ? settings.productsFolder : DEFAULT_PRODUCTS_FOLDER,
    contractsFolder: typeof settings.contractsFolder === "string" ? settings.contractsFolder : null,
    importFence: settings.importFence === true,
  };
}

/** The products folder's name, as messages print it: "products". */
export const productsFolderOf = (repoRoot: string) => repoLayout(repoRoot).productsFolder;

/** A product's folder from the root, as messages print it: "products/<key>". */
export const productPath = (repoRoot: string, productKey: string) => `${productsFolderOf(repoRoot)}/${productKey}`;
