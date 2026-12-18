# @illustrata/illustrations-kit

Builds, checks, prints and publishes illustration releases for the Illustrata
portal.

A client's annuity illustration products live in that client's own
repository, one folder each: the request a caller sends, the mapping to and
from the Coherent workbook, the pages in Typst, and saved cases. This package
turns each product into a release, a folder of checked files named by a hash
of its contents, and publishes it to Illustrata's staging bucket. An
Illustrata admin then registers the release in the portal and connects it to
a product. Nothing here can activate a release or reach production.

```text
client repository                  this package                     Illustrata portal
products/<key>/   -- build, check, print, publish -->  release  -->  register, connect, run
```

**Who uses it:** people and coding agents working in a client's
illustrations repository. If that is you, start with the repository's
`AGENTS.md` and [docs/WORKING.md](docs/WORKING.md). To change the kit itself,
start with [AGENTS.md](AGENTS.md).

## Install

A new repository starts from the illustrations template
([docs/CLIENT_REPO_SETUP.md](docs/CLIENT_REPO_SETUP.md)). In an existing one:

```bash
npm install --save-dev --save-exact @illustrata/illustrations-kit
```

Node 22.14 or later. `vitest` 4 is a peer dependency. Printing needs Typst
0.15.1 as `typst` on `PATH`, or named by the `TYPST` environment variable.
Pin an exact version: the workflows are called at the same version's tag.

## Commands

`npx --no-install illustrations <command>`, anywhere inside the repository
(or with `--root <folder>`). Leave out `[product]` to act on every product.

| Command | What it does |
|---|---|
| `build-release [product] [--out <dir>] [--skip-design-print] [--channel <name>]` | Builds and verifies `dist/releases/<definitionKey>/<releaseId>/`, and prints design mode; `--channel` builds a release channel's names |
| `approve-fixtures [product]` | Writes each saved case's approved model |
| `approve-pages [product] [--document <name>]` | Prints every saved case and writes its page text |
| `print [product] <case> [--document <name>] [--out <pdf>] [--png <dir>] [--design]` | Prints one saved case |
| `capture [product] [--case <names>] [--new <folder>]` | Sends the saved cases' requests to Coherent again, through the portal, or captures new ones |
| `copy-typst [product] [--document <name>]` | Copies the kit's `lib/review.typ` into the reviewed document |
| `tool <name> [product]` | Runs `products/<product>/tools/<name>.ts` |
| `verify-release <releaseDir>` | Checks a built release folder |
| `publish <releasesDir> (--check \| --bucket <name>) [--channel <name>]` | Checks, or publishes, every release in the folder (publishing runs in CI only) |
| `check-workflows` | The repository's workflows follow the rules |
| `template-guard` | No product keeps the template's client key |
| `sync [--strict]` | Updates the workflow tags and `AGENTS.md`'s shared section to the installed kit; `--strict` only checks |
| `doctor [--online] [--channel <name>]` | Checks the whole set-up; `--online` asks npm and GitHub too |
| `upgrade <version>` | Installs exactly that version, then syncs |

## Imports

| `@illustrata/illustrations-kit/...` | For |
|---|---|
| `types` | Types of products, mapping code and the response tables |
| `num` | Numbers with sources, and their formats. Bundled into `logic.mjs` |
| `design` | Design mode in `shape`. Bundled into `logic.mjs` |
| `review`, `review-inputs` | The type and helpers for `review.ts` |
| `placeholders` | Design mode's placeholder answers, for tests |
| `testing` | For tests and tools: saved cases, the build and its checks, printing, reading PDFs, the repository's root |
| `testing/design` | `designCaseSuite`, which registers a product's design-mode tests |
| `vitest` | `illustrationsTestConfig`, for `vitest.config.ts` |

Mapping code may use only `num`, `design` and types. The build refuses any
other kit module, any npm package and any file outside the repository.

## Layout

Products are in `products/<key>/`. A repository that also holds a client's
screens (`@illustrata/client-sdk`) sets, in `package.json`:

```json
"illustrata": { "sourceRepository": "<owner>/<name>", "productsFolder": "pdf", "contractsFolder": "contracts", "importFence": true }
```

`productsFolder` moves the products (it is part of every release ID, so
existing repositories keep `products`); `importFence` limits each product's
imports to its own folder, `contractsFolder`, the kit, Node's modules and
listed packages installed in `node_modules`, and the contracts folder's to
itself. All three are optional and off by default. The kit's workflows take
optional `typecheck-command` and `test-command` inputs (defaults
`npm run typecheck`, `npm test`) so that a combined repository runs only
its PDF side there.
[docs/CLIENT_REPO_SETUP.md](docs/CLIENT_REPO_SETUP.md), "A repository that
also holds screens".

## Workflows

Client repositories call the reusable workflows of this repository at the
tag of their installed kit:
[`client-ci.yml`](.github/workflows/client-ci.yml) (no AWS access) and
[`publish-release.yml`](.github/workflows/publish-release.yml), and, for
Dev builds, [`publish-dev.yml`](.github/workflows/publish-dev.yml).
[docs/PUBLISHING.md](docs/PUBLISHING.md) says what they do and why.
`check-workflows` also accepts the UI toolkit's `client-ci.yml` and
`publish-release.yml` at the installed UI toolkit's tag (a publish call only
in a file run on a push to `main`, or to `main` and `preview/**`, or to the
Dev branches, and by
hand, and never given a `DEFINITION_*` variable), without reading their
other inputs, and refuses every other reusable workflow.

## Release channels

`main` publishes `<clientKey>--<productKey>`, as always. A repository may
also publish unfinished work to staging from `preview/next`, as
`<clientKey>--next--<productKey>`, through its own environment
(`staging-preview-pdfs`) and role (`DEFINITION_PREVIEW_PUBLISH_ROLE_ARN`).
The workflow takes the channel, the environment and the role from the
branch, never from an input. Production refuses every channel name.
Locally, `--channel next`. [docs/PUBLISHING.md](docs/PUBLISHING.md),
"Channels"; the callers are in
[docs/CLIENT_REPO_SETUP.md](docs/CLIENT_REPO_SETUP.md), "Release channels".

**Dev builds.** Every push to any other branch can publish every product to
staging as `<clientKey>--dev--<productKey>`, for that branch, through
[`publish-dev.yml`](.github/workflows/publish-dev.yml), environment
`staging-dev` and role `DEFINITION_DEV_PUBLISH_ROLE_ARN` (without it, a
notice and nothing else). Branch, then build, then in the staging portal
"Switch to branch…" on the client's Dev tool; merge to `main` when the work
is approved. Each branch has its own release ID (the branch is in
`assets/build-source.json`); pushing again with nothing changed says "Same
as build N". [docs/PUBLISHING.md](docs/PUBLISHING.md), "Dev builds"; the
caller is in [docs/CLIENT_REPO_SETUP.md](docs/CLIENT_REPO_SETUP.md), "Dev
builds".

## Versions

Semantic versions, with Changesets.

- **Patch and minor** versions leave every product's release ID the same.
- A **major** version changes what a release holds (its bytes, so its ID) or
  needs a newer portal. Its changelog entry says which portal change must be
  live first and what a client repository has to do.
- Before 1.0 a minor version may do what a major does. Its changelog entry
  then starts with "Breaking".

This version writes `release.json` `schemaVersion` 1 and 2 (runtime
contracts 1 and 2) and `review.json` `reviewVersion` 1.

### Releasing a version

1. Every pull request with a user-visible change carries a changeset
   (`npm run changeset`).
2. On a branch from `main`: `npm run version-packages`, then
   `npm install --package-lock-only`. Update the version in the examples of
   `docs/CLIENT_REPO_SETUP.md`. Review `CHANGELOG.md` and merge.
3. Tag that commit on `main` `v<version>` and push the tag.
   `npm-publish.yml` checks that the commit is on `main` and that the tag is
   the package's version, runs every test and publishes through npm trusted
   publishing; no token is stored. A version already on npm is skipped.
4. Client repositories move with
   `npx --no-install illustrations upgrade <version>`.

Never move or delete a version's tag, and never reuse a version.

### First-time set-up

In this order, before any tag is pushed:

1. **Ruleset on `main`** (Settings, Rules, Rulesets; target: the default
   branch): pull requests required, the CI checks required, no force push,
   no deletion.
2. **Ruleset on tags `v*`**: restrict creations, updates and deletions, with
   only the kit's maintainers able to bypass it.

   Every client repository's publish job, which can assume that client's AWS
   role, runs `publish-release.yml` from this repository at a `v*` tag.
   Whoever can move a tag, or put a commit under a new one, can run code
   with those credentials and publish to npm. The check in
   `npm-publish.yml` does not stop that: a tag runs the workflow file of its
   own commit.
3. **Environment `npm`** (Settings, Environments), with deployments limited
   to the tags `v*` ("Selected branches and tags"). Create it before the
   workflow first runs: GitHub creates an unprotected environment on first
   use.
4. **Publish 0.1.0 by hand**, because npm needs the package to exist before
   it takes a trusted publisher: from a clean checkout of the commit on
   `main` that will be tagged, `npm ci --ignore-scripts`, `npm run ci`,
   `npm publish --access public`.
5. **Trusted publisher** on npmjs.com, in the package's settings: this
   repository, workflow `npm-publish.yml`, environment `npm`, with
   `npm publish` allowed (the workflow publishes directly). Then disallow
   publishing with tokens there. npm keeps a new trusted publisher pending
   until it has published once, with a deadline two days later: release the
   next version from GitHub before then.
6. **Push the tag `v0.1.0`** at that same commit. The workflow finds the
   version on npm and publishes nothing; client repositories can now call
   the workflows at it.

## Documents

| File | Covers |
|---|---|
| [docs/CLIENT_REPO_SETUP.md](docs/CLIENT_REPO_SETUP.md) | Setting up a client repository, end to end |
| [docs/WORKING.md](docs/WORKING.md) | Everyday jobs, step by step; what goes in each file; upgrading the kit |
| [docs/FORMAT.md](docs/FORMAT.md) | The release, mapping code, the model, saved cases, `response.ts`, `review.ts`, design mode |
| [docs/PAGES.md](docs/PAGES.md) | Element labels on the pages |
| [docs/WORKBENCH.md](docs/WORKBENCH.md) | The PDF workbench: adding it to a product, and what is checked |
| [docs/PUBLISHING.md](docs/PUBLISHING.md) | How a release is published, the workflow rules, when a run fails |
| [docs/AGENTS_SHARED.md](docs/AGENTS_SHARED.md) | The rules section every client repository's `AGENTS.md` carries |
| [AGENTS.md](AGENTS.md) | Rules for changing this repository |
