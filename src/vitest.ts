/* The vitest settings a client repository needs, for its vitest.config.ts:

     import { illustrationsTestConfig } from "@illustrata/illustrations-kit/vitest";
     export default illustrationsTestConfig();

   - the products' tests, and time for the ones that run esbuild, the
     TypeScript parser and Typst;
   - the kit processed by vitest instead of loaded by Node. The kit imports
     products' .ts files (product.ts, logic.ts, review.ts) as it runs;
     going through vitest they load on every Node version, and are the same
     modules the test files import. */

import { defineConfig, mergeConfig, type ViteUserConfig } from "vitest/config";

/** The settings, with the repository's own (more test files, for one)
 *  merged in. */
export function illustrationsTestConfig(own: ViteUserConfig = {}): ViteUserConfig {
  return mergeConfig(
    defineConfig({
      test: {
        environment: "node",
        include: ["products/*/tests/**/*.test.ts"],
        testTimeout: 60_000,
        server: { deps: { inline: [/[\\/]@illustrata[\\/]illustrations-kit[\\/]dist[\\/]/] } },
      },
    }),
    own,
  ) as ViteUserConfig;
}
