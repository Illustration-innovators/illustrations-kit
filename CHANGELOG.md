# @illustrata/illustrations-kit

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
