/* Which products a command acts on, and the command-line arguments that say
   so. Used by src/cli.ts; kept apart from it so the tests can call it.

   A product is a folder under products/ (or the folder package.json's
   illustrata.productsFolder names, src/layout.ts) that has a product.ts.
   Commands
   take the product key as their first argument and, when it is left out:
   - build-release, approve-fixtures, approve-pages and tool act on every
     product (tool: every product that has the tool);
   - print needs exactly one product, and otherwise names the products. */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { productsFolderOf } from "./layout.ts";

const KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Every folder under the products folder with a product.ts, sorted. */
function productFolders(repoRoot: string): string[] {
  const dir = join(repoRoot, productsFolderOf(repoRoot));
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, "product.ts")))
    .map((e) => e.name)
    .sort();
}

/** Every product key, sorted: each such folder whose name is a key. */
export const listProducts = (repoRoot: string): string[] => productFolders(repoRoot).filter((name) => KEY.test(name));

/** Such folders whose name is not a key: the commands skip them, and doctor
 *  reports them. */
export const misnamedProducts = (repoRoot: string): string[] => productFolders(repoRoot).filter((name) => !KEY.test(name));

const productList = (keys: string[]) => (keys.length ? keys.join(", ") : "none");

/** The named product, refused unless it is one of the products. */
export function checkProductKey(repoRoot: string, key: string): string {
  const keys = listProducts(repoRoot);
  if (!keys.includes(key)) throw new Error(`There is no product "${key}" (${productsFolderOf(repoRoot)}/${key}/product.ts). Products: ${productList(keys)}`);
  return key;
}

/** The named product, or every product when none is named. */
export function productsFor(repoRoot: string, key: string | undefined): string[] {
  if (key !== undefined) return [checkProductKey(repoRoot, key)];
  const keys = listProducts(repoRoot);
  if (!keys.length) throw new Error(`There are no products: no ${productsFolderOf(repoRoot)}/<key>/product.ts`);
  return keys;
}

export interface ParsedArgs {
  positionals: string[];
  options: Record<string, string>;
}

/** Splits arguments into positionals and `--name value` options. Every
 *  option takes a value, and only the names in `allowed` are accepted. */
export function parseArgs(args: string[], allowed: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const options: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    if (!allowed.includes(arg)) throw new Error(`Unknown option ${arg}${allowed.length ? ` (options: ${allowed.join(", ")})` : ""}`);
    const value = args[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`${arg} needs a value`);
    if (arg in options) throw new Error(`${arg} is given twice`);
    options[arg] = value;
    i++;
  }
  return { positionals, options };
}

/** The options back as arguments, for a command that reads them itself. */
export const optionArgs = (options: Record<string, string>) => Object.entries(options).flat();

/** At most one positional: the product key. */
export function onlyProductKey(command: string, positionals: string[]): string | undefined {
  if (positionals.length > 1) throw new Error(`${command} takes at most one product key, not ${positionals.join(" ")}`);
  return positionals[0];
}

/** print's positionals, [productKey] <case>. The key may be left out only
 *  when there is exactly one product. */
export function printTarget(repoRoot: string, positionals: string[]): { productKey: string; caseName: string } {
  const usage = "Usage: print [productKey] <case> [--document <name>] [--out <file.pdf>] [--png <dir>]";
  if (positionals.length === 2) return { productKey: checkProductKey(repoRoot, positionals[0]!), caseName: positionals[1]! };
  if (positionals.length !== 1) throw new Error(usage);
  const keys = listProducts(repoRoot);
  const only = positionals[0]!;
  if (keys.includes(only)) throw new Error(`Name a saved case of ${only}. ${usage}`);
  if (keys.length !== 1) throw new Error(`There are ${keys.length} products; name one: print <productKey> ${only}. Products: ${productList(keys)}`);
  return { productKey: keys[0]!, caseName: only };
}

/** tool's positionals, <tool> [productKey]: the products whose
 *  tools/<tool>.ts the command runs. */
export function toolTargets(repoRoot: string, positionals: string[]): { tool: string; productKeys: string[] } {
  const [tool, key, ...extra] = positionals;
  if (!tool || extra.length) throw new Error("Usage: tool <name> [productKey]");
  if (!KEY.test(tool)) throw new Error(`"${tool}" is not a tool name`);
  const folder = productsFolderOf(repoRoot);
  const has = (k: string) => existsSync(join(repoRoot, folder, k, "tools", `${tool}.ts`));
  if (key !== undefined) {
    checkProductKey(repoRoot, key);
    if (!has(key)) throw new Error(`${folder}/${key}/tools/${tool}.ts does not exist`);
    return { tool, productKeys: [key] };
  }
  const productKeys = listProducts(repoRoot).filter(has);
  if (!productKeys.length) throw new Error(`No product has tools/${tool}.ts`);
  return { tool, productKeys };
}
