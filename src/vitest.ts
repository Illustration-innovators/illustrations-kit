/* The vitest settings a client repository needs, for its vitest.config.ts:

     import { illustrationsTestConfig } from "@illustrata/illustrations-kit/vitest";
     export default illustrationsTestConfig();

   - the products' tests, and time for the ones that run esbuild, the
     TypeScript parser and Typst;
   - the kit processed by vitest instead of loaded by Node. The kit imports
     products' .ts files (product.ts, logic.ts, review.ts) as it runs;
     going through vitest they load on every Node version, and are the same
     modules the test files import.

   The products' folder is products/, or the one package.json's
   illustrata.productsFolder names (src/layout.ts). vitest reads its config
   in the folder it runs from, so that is where package.json is looked for:
   the nearest folder at or above it with illustrata.sourceRepository, or
   the folder given as `root`. */

import { defineConfig, mergeConfig, type ViteUserConfig } from "vitest/config";
import { DEFAULT_PRODUCTS_FOLDER, productsFolderOf } from "./layout.ts";
import { findProjectRoot, projectRootAt } from "./root.ts";

/** The folder vitest is run in's products folder: "products" when no
 *  project root is found there (a config read outside a repository). */
function productsFolderFrom(root: string | undefined): string {
  let repoRoot: string;
  try {
    repoRoot = root === undefined ? findProjectRoot(process.cwd()) : projectRootAt(root);
  } catch {
    if (root !== undefined) throw new Error(`illustrationsTestConfig: ${root} is not an illustrations repository's root`);
    return DEFAULT_PRODUCTS_FOLDER;
  }
  return productsFolderOf(repoRoot);
}

/** The settings, with the repository's own (more test files, for one)
 *  merged in. `options.root` is the repository's root, when vitest runs
 *  from another folder. */
export function illustrationsTestConfig(own: ViteUserConfig = {}, options: { root?: string } = {}): ViteUserConfig {
  return mergeConfig(
    defineConfig({
      test: {
        environment: "node",
        include: [`${productsFolderFrom(options.root)}/*/tests/**/*.test.ts`],
        testTimeout: 60_000,
        server: { deps: { inline: [/[\\/]@illustrata[\\/]illustrations-kit[\\/]dist[\\/]/] } },
      },
    }),
    own,
  ) as ViteUserConfig;
}
