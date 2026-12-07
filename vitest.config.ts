import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = fileURLToPath(new URL("./src/", import.meta.url));

export default defineConfig({
  resolve: {
    // The samples import the kit by its package name. Loaded as source they
    // get src/; bundled into a logic.mjs they get dist/, as in a client
    // repository.
    alias: [
      { find: /^@illustrata\/illustrations-kit\/testing\/design$/, replacement: `${src}design-suite.ts` },
      { find: /^@illustrata\/illustrations-kit\/([a-z-]+)$/, replacement: `${src}$1.ts` },
    ],
  },
  test: {
    environment: "node",
    include: ["tests/*.test.ts"],
    // The release tests run esbuild, the TypeScript parser and Typst.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
