/* The template guard: a repository made from the illustrations template
   keeps the sample's client key, "example", until its set-up has run. CI
   fails until then, so nothing is built under a key that belongs to no
   client. The template repository itself is exempt (--template, or
   ILLUSTRATA_IS_TEMPLATE=true, which client-ci.yml sets from GitHub). */

import { DEFAULT_PRODUCTS_FOLDER } from "./layout.ts";
import { loadProduct } from "./release.ts";
import { listProducts } from "./targets.ts";

export const TEMPLATE_CLIENT_KEY = "example";

export const isTemplate = (args: readonly string[], env: NodeJS.ProcessEnv = process.env) => args.includes("--template") || env.ILLUSTRATA_IS_TEMPLATE === "true";

/** Every product's client key. */
export async function clientKeys(repoRoot: string): Promise<{ productKey: string; clientKey: string }[]> {
  const out = [];
  for (const productKey of listProducts(repoRoot)) out.push({ productKey, clientKey: (await loadProduct(repoRoot, productKey)).clientKey });
  return out;
}

/** A problem for each product that still has the template's client key. */
export const templateGuardProblems = (keys: readonly { productKey: string; clientKey: string }[], productsFolder = DEFAULT_PRODUCTS_FOLDER) =>
  keys.filter((k) => k.clientKey === TEMPLATE_CLIENT_KEY).map((k) => `${productsFolder}/${k.productKey} still has the template's client key "${TEMPLATE_CLIENT_KEY}": run the template's set-up (npm run init)`);
