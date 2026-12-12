# @illustrata/illustrations-kit

## 0.5.0

### Minor Changes

- c8bfc59: One repository for a client's screens and PDF products.

  - Three optional settings in `package.json`'s `illustrata` block: `productsFolder` (default `"products"`; a combined repository sets `"pdf"`; one lower-case name, not `ui`, `contracts`, `node_modules` or `dist`), `contractsFolder` (lower-case; not the products folder, `products`, `ui`, `node_modules` or `dist`, and no `calculator.manifest.json` or `product.ts` in it) and `importFence` (default off). Every command, test helper, `doctor`, `designCaseSuite` and `illustrationsTestConfig` (new optional second argument `{ root }`) read the folder.
  - The import fence: every file in a product's folder imports only from that folder, the contracts folder, the kit, Node's built-in modules and listed packages that resolve (installed in `node_modules`), never `react`, `react-dom` or `@illustrata/client-sdk`; the contracts folder imports only itself. `doctor` notes unknown keys in the `illustrata` block and products left in `products/` after a move. esbuild resolves every import (links, re-exports, workspace packages, chains through contracts) and TypeScript's parser reads type-only ones; `doctor` and `build-release` check it, and the build also checks what went into `logic.mjs`.
  - `client-ci.yml` and the test job of `publish-release.yml` take optional `typecheck-command` and `test-command` inputs (defaults `npm run typecheck` and `npm test`); the publish job never reads them. Callers may pass them as literal text.
  - `check-workflows` accepts jobs that call the UI toolkit's (`@illustrata/client-sdk`) `client-ci.yml` and `publish-release.yml` at the installed UI toolkit's tag. A file with a UI publish call must run only on a push to `main` and optionally by hand, and each of the call's inputs must be literal text or exactly `${{ vars.<NAME> }}` with no `DEFINITION_` name (nor one in its `strategy`). The kit's CI caller may also use the concurrency group `pdf-ci-${{ github.ref }}`. Every other reusable workflow is still refused, and refusal messages say what is allowed.

  A repository that sets none of this builds the same release IDs and passes the same checks as before. Renaming the products folder changes every release ID, so existing repositories keep `products/`. No portal change needed.

## 0.4.0

### Minor Changes

- d579b4e: PDF trace map. A product's `review.ts` may set `trace`: rules saying which model values each labelled element prints, for the portal's PDF trace of logged calls (Request Logs, "Trace PDF"). New `/trace` entry: `traceElements`, `traceProblems`, `traceCoverage`, `matchElement`, `resolvePath`, `reviewKey`, `TRACE_LIMITS`. The build validates the rules and `designCaseSuite` checks them on every saved case. `review.json` carries `trace` (optional within `reviewVersion` 1), so a product that adds it gets a new release ID; nothing else changes and products without it build the same release IDs. A portal without the PDF trace ignores the key.

## 0.3.0

### Minor Changes

- Breaking (release IDs): sample values for the PDF workbench. A product's `review.ts` may set `sampleValues: true`; the portal can then render design mode with the base case's numbers kept (workbook version `"sample"`). New: `SAMPLE_WORKBOOK_VERSION` and `isSamplePreview` in `/design`, `designLedgerRows(..., { keepValues })`, `sampleOutputs`, `sampleOutputs1` and `sampleAnswers2` in `/placeholders`. `isDesignPreview` is also true in sample mode. `lib/review.typ`'s `design-mark` prints "Sample values: hypothetical, not calculated" when `document.samplePreview` is set; copy it with `copy-typst`. The build and `designCaseSuite` check every saved case in sample mode for products that opt in. Every release ID changes (the bundled `design` module and `review.typ` changed); products that do not opt in print exactly as before. Portal first: the platform must accept `sampleValues` in `review.json` and the `"sample"` workbook version (the PDF Workbench sample values change) on staging before a product publishes a release that sets it.

## 0.2.0

### Minor Changes

- Breaking: `illustrations capture` calls Coherent through the Illustrata portal (`POST /api/<product>/cv-outputs`) instead of directly. In `.env`, replace `SPARK_API_KEY`, `SPARK_TENANT`, `SPARK_KEY_HEADER` and `SPARK_URL_<PRODUCT>` with `ILLUSTRATA_API_URL`, `ILLUSTRATA_API_KEY` and `ILLUSTRATA_PRODUCT_<PRODUCT>` (the product's slug in the portal). The portal's cv-outputs route must be live first. No release ID changes.

## 0.1.1

### Patch Changes

- First version published from GitHub. README: npm's deadline for a new trusted
  publisher. No change to commands, checks or release IDs.

## 0.1.0

### Minor Changes

- First version: the kit as a package, for one illustrations repository per
  client. Products built before with a copy of the kit in `kit/` keep their
  release IDs.

  - `illustrations` command line and the entries listed in README.md.
  - The repository's root is found from where the command runs, or `--root`.
  - `logic.mjs` may hold only the repository's files and the kit's `num` and
    `design`; the build refuses any other kit module, npm package or file.
  - In GitHub Actions the build and the publisher refuse a release whose
    `sourceRepository` is not the repository the run is for.
  - Reusable workflows `client-ci.yml` and `publish-release.yml`, and
    `check-workflows`, `doctor`, `sync`, `upgrade`, `template-guard` and
    `copy-typst` for client repositories.
