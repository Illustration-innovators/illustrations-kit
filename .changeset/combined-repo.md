---
"@illustrata/illustrations-kit": minor
---

One repository for a client's screens and PDF products.

- Three optional settings in `package.json`'s `illustrata` block: `productsFolder` (default `"products"`; a combined repository sets `"pdf"`; one lower-case name, not `ui`, `contracts`, `node_modules` or `dist`), `contractsFolder` (lower-case; not the products folder, `products`, `ui`, `node_modules` or `dist`, and no `calculator.manifest.json` or `product.ts` in it) and `importFence` (default off). Every command, test helper, `doctor`, `designCaseSuite` and `illustrationsTestConfig` (new optional second argument `{ root }`) read the folder.
- The import fence: every file in a product's folder imports only from that folder, the contracts folder, the kit, Node's built-in modules and listed packages that resolve (installed in `node_modules`), never `react`, `react-dom` or `@illustrata/client-sdk`; the contracts folder imports only itself. `doctor` notes unknown keys in the `illustrata` block and products left in `products/` after a move. esbuild resolves every import (links, re-exports, workspace packages, chains through contracts) and TypeScript's parser reads type-only ones; `doctor` and `build-release` check it, and the build also checks what went into `logic.mjs`.
- `client-ci.yml` and the test job of `publish-release.yml` take optional `typecheck-command` and `test-command` inputs (defaults `npm run typecheck` and `npm test`); the publish job never reads them. Callers may pass them as literal text.
- `check-workflows` accepts jobs that call the UI toolkit's (`@illustrata/client-sdk`) `client-ci.yml` and `publish-release.yml` at the installed UI toolkit's tag. A file with a UI publish call must run only on a push to `main` and optionally by hand, and each of the call's inputs must be literal text or exactly `${{ vars.<NAME> }}` with no `DEFINITION_` name (nor one in its `strategy`). The kit's CI caller may also use the concurrency group `pdf-ci-${{ github.ref }}`. Every other reusable workflow is still refused, and refusal messages say what is allowed.

A repository that sets none of this builds the same release IDs and passes the same checks as before. Renaming the products folder changes every release ID, so existing repositories keep `products/`. No portal change needed.
