# @illustrata/illustrations-kit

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
