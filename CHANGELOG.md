# @illustrata/illustrations-kit

## 0.7.0

### Minor Changes

- Dev builds. Every push to a branch other than `main` (and other than
  `preview/**`) can publish every product to staging as
  `<clientKey>--dev--<productKey>`, labelled with its branch; in the staging
  portal a Dev tool's "Switch to branch…" picks the branch. Branch, build,
  switch; merge to `main` when the work is approved. Plain and `next`
  releases are unchanged, byte for byte (same release IDs and
  `release.json`).

  - New reusable workflow `publish-dev.yml`, called from a file of its own
    (`docs/CLIENT_REPO_SETUP.md`, "Dev builds") on a push to every branch
    but `main`, `preview/**`, `gh-readonly-queue/**` (the merge queue),
    `dependabot/**` and `renovate/**`, with no
    path filter, and by hand. Environment `staging-dev`, role variable
    `DEFINITION_DEV_PUBLISH_ROLE_ARN`; without the variable it shows a
    notice and publishes nothing, so the caller can be merged first. A
    publish whose branch moved on or was deleted ends green with a notice
    and runs no step with credentials: it asks GitHub for the branch's head
    before checking anything out. The
    documented caller's `if` also skips manual runs on `main` and
    `preview/**`. Tags,
    pull requests and forks never publish. A newer push cancels the checks
    and build, never a publish that has started. `publish-release.yml` is
    unchanged.
  - A Dev release holds `assets/build-source.json`
    (`{"version":1,"ref":"refs/heads/<branch>"}`), so each branch has its
    own release ID and the same branch built again keeps it, and its
    `release.json` ends with `source` (`channel`, `ref`, `repositoryId`,
    `runId`, `runAttempt`). Publishing the same branch again compares
    without `source` and says "Same as build N … pick build N" (log and
    run summary). Branch names compare as exact strings.
  - The branch rule, shared word for word with the portal and the UI
    toolkit: 1 to 200 characters, not `main`, not under `preview/`, no
    control, format, surrogate or line or paragraph separator character.
    A Dev build's summary drops those characters instead of failing.
  - `build-release`, `publish` and `doctor` take `--channel dev` (allowed in
    GitHub Actions, where the branch is `GITHUB_REF`'s) and, locally,
    `--branch <name>`. `check-workflows` accepts one Dev caller and the UI
    toolkit's publish caller on the same branches; `doctor --online` checks
    `staging-dev` (`*` and `**/*`, branches only).
  - A Dev build refuses a release file path holding `--dev--` or
    `--next--`; plain and `next` builds get no new refusal.
  - `doctor --online`: a missing `staging-dev` is a note until the Dev role
    variable is set, then a failure; wrong patterns always fail.

  Known follow-up, unchanged here: `publish-release.yml`'s head check
  (main and `preview/**`) compares against what its own full-history
  checkout fetched, so it may not stop a run that was overtaken. Write-once
  storage and manual activation in the portal make that harmless today.

  Portal first: staging must know the `dev` channel (its known channels,
  and a `source` rule for `dev` that accepts `refs/heads/<branch>` by the
  branch rule) and production must refuse `--dev--` names before a
  repository publishes Dev builds. The platform's Dev roles and each
  repository's `staging-dev` environment come before the variable.

  Upgrading: `npx --no-install illustrations upgrade 0.7.0` (the shared
  section of `AGENTS.md` changed). Existing repositories need no other
  change; Dev builds start when `pdf-dev.yml` is added.

## 0.6.0

### Minor Changes

- Release channels. A repository may publish unfinished work to staging from a
  preview branch, `preview/<channel>` (the kit knows `next`), under
  `<clientKey>--<channel>--<productKey>`; `main` publishes exactly as before,
  with the same release IDs.

  - `publish-release.yml` takes an optional `preview-role-arn` input. On
    `main` its `publish` job runs as before (environment `staging-candidates`,
    `role-arn`); on `preview/<channel>` a second job, `publish-preview`, runs
    in environment `staging-preview-pdfs` with `preview-role-arn`, each fixed
    in the file. Both publish only from their branch's head. The test job
    first checks the target: any other ref, a channel the kit does not
    know, a missing preview role or one equal to `role-arn` stop the run.
  - `check-workflows` accepts the callers on `main` and `preview/**`
    (`docs/CLIENT_REPO_SETUP.md`, "Release channels"); the main-only callers
    stay valid. It accepts the UI toolkit's publish caller on `main` and
    `preview/**` too, and refuses an `ILLUSTRATA_*` variable as an input of
    the kit's publish caller.
  - `build-release`, `publish` and `doctor` take `--channel <name>` locally
    and print the names they use; in GitHub Actions the channel comes from
    `GITHUB_REF`, and `--channel` is refused. `doctor --online` checks the
    preview environment and variable when the release workflow runs on
    `preview/**`: the preview environment limited to `preview/next` (or,
    with a note, `preview/*`), and a ruleset on `preview/next`.
  - The build, `verify-release` and the publisher accept a `definitionKey` of
    `<clientKey>--<channel>--<productKey>` for a known channel; `contract.json`
    holds it, so a channel's release ID differs from `main`'s. No new
    `release.json` field.

  Portal: staging must accept three-part definition keys, and production
  refuse them, before a repository publishes from a preview branch.

  Upgrading: run `npx --no-install illustrations upgrade <version>` (it
  syncs); the shared section of `AGENTS.md` changed, so `sync --strict` and
  `doctor` fail until it is synced. Small behaviour changes for existing
  repositories, which otherwise need no change:

  - In GitHub Actions, `build-release`, `publish` and `doctor` need
    `GITHUB_REF` (GitHub always sets it).
  - CI on a push to a `preview/<name>` branch whose channel the kit does not
    know fails.
  - A manual run of a main-only release workflow started from a preview
    branch now runs the test job, whose release target step fails (no
    `preview-role-arn`); before, nothing ran. Nothing is published either
    way.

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
