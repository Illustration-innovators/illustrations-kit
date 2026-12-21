# Setting up a client's illustrations repository

From nothing to a product connected in the staging portal. Each step says
who does it: the **developer** of the client's products, or an **Illustrata
maintainer** (who has the portal's admin and its AWS set-up).

The order matters in one place: **the `staging-candidates` environment,
limited to `main`, exists before the publishing role does** (step 3 before
step 4). The role trusts the environment by name and has no branch rule of
its own, and GitHub creates an unprotected environment the first time a
workflow names one. With the role in place first, any branch could publish.

`docs/...` is the kit's, this folder.

## 1. Decide the names (maintainer and developer)

- **Client key.** The client's key in the portal: lower-case words joined by
  single hyphens (`acme`). One repository belongs to one client, and a
  client key to one repository. `example` is the template's and is refused.
- **Product keys.** One per product, the same form (`fixed-annuity`). Use
  the portal product's slug. A definition key, `<clientKey>--<productKey>`,
  never changes. A preview branch publishes
  `<clientKey>--<channel>--<productKey>` (`docs/PUBLISHING.md`, "Channels").
- **Repository.** Its final `<owner>/<name>` on GitHub. Renaming it later
  affects every published release (`docs/PUBLISHING.md`, "A release
  published with the wrong repository").

The client must exist and be active in the staging portal.

## 2. Make the repository (developer)

Start from the illustrations template: "Use this template" on GitHub, clone
the copy, then `npm ci` and `npm run init`, which asks for the names above
and rewrites the sample. CI fails until it has run.

What a finished repository has, whichever way it was made:

| File | What |
|---|---|
| `package.json` | below |
| `package-lock.json` | committed; every workflow installs with `npm ci`. Create the first one with `npx npm@11 install`: npm 10, which comes with Node 22, fails on vitest 4's peer dependencies when there is no lockfile yet |
| `products/<key>/` | the products (`docs/WORKING.md`, "Add a product") |
| `tsconfig.json`, `vitest.config.ts` | below |
| `.github/workflows/ci.yml`, `release.yml` | below |
| `.gitattributes` | at least `* text=auto eol=lf`, `*.ttf binary`, `*.otf binary`, `*.png binary` |
| `.gitignore` | at least `node_modules/`, `dist/`, `.env` |
| `.nvmrc` | `22` (Node 22.14 or later) |
| `AGENTS.md` | the client's own rules, then the kit's shared section, which `npx --no-install illustrations sync` writes |
| `README.md` | what the repository holds, for people |

### `package.json`

```json
{
  "name": "acme-illustrations",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "engines": { "node": ">=22.14" },
  "illustrata": { "sourceRepository": "<owner>/acme-illustrations" },
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc -p tsconfig.json --noEmit"
  },
  "devDependencies": {
    "@illustrata/illustrations-kit": "0.7.0",
    "@types/node": "22.18.0",
    "typescript": "5.9.3",
    "vitest": "4.1.12"
  }
}
```

`illustrata.sourceRepository` is the repository's name on GitHub, letter
case included. It is how the commands find the repository's root, and it is
written into every release. `typescript` is there for the repository's own
`npm run typecheck`. The kit brings what it uses itself at fixed versions
(esbuild, tsx, TypeScript, pdf.js, a YAML parser): do not list esbuild, tsx,
pdf.js or yaml, and do not replace any of them with `overrides` (the build
refuses another esbuild, which could change every release ID).

### `tsconfig.json` and `vitest.config.ts`

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "isolatedModules": true,
    "verbatimModuleSyntax": true,
    "allowImportingTsExtensions": true,
    "resolveJsonModule": true,
    "skipLibCheck": true,
    "noEmit": true,
    "types": ["node"]
  },
  "include": ["products", "vitest.config.ts"]
}
```

```ts
import { illustrationsTestConfig } from "@illustrata/illustrations-kit/vitest";

export default illustrationsTestConfig();
```

`illustrationsTestConfig` takes the repository's own vitest settings as an
argument and merges them in.

### A repository that also holds screens

A client whose screens (built with `@illustrata/client-sdk`) and PDF products
share one repository keeps its PDF products in `pdf/<key>/` instead of
`products/<key>/`, next to `ui/` (the screens) and `contracts/` (plain data
and types both sides agree on). Three optional settings in `package.json`'s
`illustrata` block say so:

```json
"illustrata": {
  "sourceRepository": "<owner>/acme",
  "productsFolder": "pdf",
  "contractsFolder": "contracts",
  "importFence": true
}
```

| Setting | Default | What |
|---|---|---|
| `productsFolder` | `"products"` | The folder at the root that holds the products: one lower-case folder name (letters, digits, `.`, `_`, `-`; not a path), and not `ui`, `contracts`, `node_modules` or `dist`. Every command, test helper, `doctor` and `illustrationsTestConfig` read it |
| `contractsFolder` | none | A lower-case folder at the root that a product may import from while the fence is on. Not the products folder, `products`, `ui`, `node_modules` or `dist`, and never a folder with a `calculator.manifest.json` or a `product.ts` anywhere in it |
| `importFence` | `false` | The import fence, below. `doctor` and `build-release` check it |

With the fence on, every TypeScript or JavaScript file in a product's folder
(`product.ts`, `logic.ts`, `review.ts`, `response.ts`, tests, tools) imports
only from:

- the product's own folder;
- the contracts folder;
- the kit;
- Node's built-in modules;
- packages `package.json` lists that resolve from the file (installed in
  `node_modules`); a listed package that does not resolve is refused. A
  listed package that resolves to a folder of the repository (a workspace
  package, a link) counts as that folder, so it is refused unless the folder
  is allowed.

`react`, `react-dom` and `@illustrata/client-sdk` (and their subpaths), the
screens' packages, are always refused in a product's files, listed or not.

The contracts folder's files import only each other: no packages, not even
the kit's types, and no Node built-ins.

Each import is checked twice. esbuild resolves every import of every file in
the product's folder and the contracts folder, following links, re-exports
(`export * as`) and chains through `contracts/` to the files they really
reach. TypeScript's parser lists every import as written, including type-only
ones (`import type`, `typeof import(...)`, `import x = require(...)`,
`/// <reference>`). A path alias, an absolute path or `file:` URL, an
`import()` or `require()` of anything but literal text, and
`import.meta.glob` are refused. The build also refuses any file esbuild
bundled into `logic.mjs` from outside the allowed folders. The fence does
not try to catch `createRequire(...)`, `require` under another name, paths
given to `vi.mock` and the like, or files read with `fs`: it is a guard
against mistakes, not a boundary.

A new combined repository sets all three settings. Do not rename `products/`
in an existing repository: esbuild writes each bundled file's path into
`logic.mjs`, so the folder's name is part of every release ID, and every
product would need verifying again for nothing. Turning the fence on changes
no release ID.

The root `tsconfig.json` stays the PDF side's (include `pdf` and `contracts`
instead of `products`); the screens keep their own under `ui/`. In a root
`vitest.config.ts` with a project per side, the PDF project is
`illustrationsTestConfig({ test: { name: "pdf" } })`, run from the root (or
pass `{ root }` as a second argument).

The scripts, by convention: `pdf:typecheck` and `pdf:test` for the PDF side,
`ui:ci` for the screens, and root `npm test` and `npm run check` run both
sides locally. `doctor` still needs a `typecheck` and a `test` script. The
PDF workflows pass `typecheck-command: npm run pdf:typecheck` and
`test-command: npm run pdf:test` to the kit's workflows, so their runners
(which have Typst) run only the PDF side. The UI workflows pass
`ci-command: npm run ui:ci` to the UI toolkit's (`ci-command` needs
`@illustrata/client-sdk` 0.5.0 or later), so its runners (no Typst) run
only the screens. The PDF callers, `.github/workflows/pdf-ci.yml` and
`.github/workflows/pdf-release.yml`:

```yaml
name: PDF CI

on:
  pull_request:
  push:
    branches:
      - main

permissions: {}

concurrency:
  group: pdf-ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  ci:
    uses: Illustration-innovators/illustrations-kit/.github/workflows/client-ci.yml@v<version>
    permissions:
      contents: read
    with:
      typecheck-command: npm run pdf:typecheck
      test-command: npm run pdf:test
```

```yaml
name: PDF Release

on:
  push:
    branches:
      - main
  workflow_dispatch:

permissions: {}

jobs:
  release:
    if: vars.DEFINITION_PUBLISH_ENABLED == 'true'
    uses: Illustration-innovators/illustrations-kit/.github/workflows/publish-release.yml@v<version>
    permissions:
      contents: read
      id-token: write
    with:
      role-arn: ${{ vars.DEFINITION_PUBLISH_ROLE_ARN }}
      aws-region: ${{ vars.DEFINITION_AWS_REGION }}
      bucket: ${{ vars.DEFINITION_BUCKET }}
      typecheck-command: npm run pdf:typecheck
      test-command: npm run pdf:test
```

The PDF CI caller's concurrency group is `pdf-ci-${{ github.ref }}` (the
kit also accepts `ci-${{ github.ref }}`, or none). The UI CI caller in the
same repository must not use the same group, or each run cancels the other:
keep the two groups different (the UI toolkit's template uses
`ci-${{ github.ref }}`).

The commands are literal text (no `${{ }}`), run with `bash -c` in the job
that holds no credentials; empty or spaces mean the default. They never reach
the publish job. The UI toolkit's own callers sit beside these: see
`docs/PUBLISHING.md`, "Checks on the workflows", for what `check-workflows`
accepts from them.

### `.github/workflows/ci.yml`

```yaml
name: CI

on:
  pull_request:
  push:
    branches:
      - main

permissions: {}

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  ci:
    uses: Illustration-innovators/illustrations-kit/.github/workflows/client-ci.yml@v0.7.0
    permissions:
      contents: read
```

### `.github/workflows/release.yml`

```yaml
name: Release

on:
  push:
    branches:
      - main
  workflow_dispatch:

permissions: {}

jobs:
  release:
    if: vars.DEFINITION_PUBLISH_ENABLED == 'true'
    uses: Illustration-innovators/illustrations-kit/.github/workflows/publish-release.yml@v0.7.0
    permissions:
      contents: read
      id-token: write
    with:
      role-arn: ${{ vars.DEFINITION_PUBLISH_ROLE_ARN }}
      aws-region: ${{ vars.DEFINITION_AWS_REGION }}
      bucket: ${{ vars.DEFINITION_BUCKET }}
```

Both exactly as shown, at the installed kit's version:
`npx --no-install illustrations sync` sets the tags, and
`npx --no-install illustrations check-workflows` refuses anything else
(`docs/PUBLISHING.md`, "Checks on the workflows"). Each job may add the
optional inputs `typecheck-command` and `test-command` (defaults
`npm run typecheck` and `npm test`) under `with`, as literal text; a
repository that also holds screens does (above).

### Release channels

A repository that publishes work that is not finished to staging from
`preview/next`, beside `main` (`docs/PUBLISHING.md`, "Channels"), runs both
callers on pushes to `preview/**` too, and passes the release workflow the
preview role. Set up the environment and the variable first (steps 3 and
4). For a repository that also holds screens:

#### `.github/workflows/pdf-ci.yml` with release channels

```yaml
name: PDF CI

on:
  pull_request:
  push:
    branches:
      - main
      - preview/**

permissions: {}

concurrency:
  group: pdf-ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  ci:
    uses: Illustration-innovators/illustrations-kit/.github/workflows/client-ci.yml@v<version>
    permissions:
      contents: read
    with:
      typecheck-command: npm run pdf:typecheck
      test-command: npm run pdf:test
```

#### `.github/workflows/pdf-release.yml` with release channels

```yaml
name: PDF Release

on:
  push:
    branches:
      - main
      - preview/**
  workflow_dispatch:

permissions: {}

jobs:
  release:
    if: vars.DEFINITION_PUBLISH_ENABLED == 'true'
    uses: Illustration-innovators/illustrations-kit/.github/workflows/publish-release.yml@v<version>
    permissions:
      contents: read
      id-token: write
    with:
      role-arn: ${{ vars.DEFINITION_PUBLISH_ROLE_ARN }}
      aws-region: ${{ vars.DEFINITION_AWS_REGION }}
      bucket: ${{ vars.DEFINITION_BUCKET }}
      preview-role-arn: ${{ vars.DEFINITION_PREVIEW_PUBLISH_ROLE_ARN }}
      typecheck-command: npm run pdf:typecheck
      test-command: npm run pdf:test
```

A repository with only PDF products makes the same two changes to `ci.yml`
and `release.yml`, without the command inputs. Exactly these forms:
`preview/**`, after `main`, block style; `workflow_dispatch` may be left
out; `preview-role-arn` only with the `preview/**` trigger, and only from
`DEFINITION_PREVIEW_PUBLISH_ROLE_ARN`. The called workflow chooses the
environment and the role from the branch, never from an input. `main`
builds and publishes exactly what it did before.

### Dev builds

With Dev builds, every push to a branch other than `main` (and other than
`preview/**`, if the repository still has release channels, and other than
the merge queue's `gh-readonly-queue/**`) publishes every
product to staging as `<clientKey>--dev--<productKey>`, labelled with the
branch; in the staging portal a Dev tool's "Switch to branch…" then picks
the branch (`docs/PUBLISHING.md`, "Dev builds"). Add one more workflow file;
`ci.yml` and `release.yml` stay as they are. Until the variable
`DEFINITION_DEV_PUBLISH_ROLE_ARN` exists the runs only show a notice, so
the file can be merged before the Dev role exists.

#### `.github/workflows/pdf-dev.yml` for Dev builds

```yaml
name: PDF Dev

on:
  push:
    branches:
      - '**'
      - '!main'
      - '!preview/**'
      - '!gh-readonly-queue/**'
      - '!dependabot/**'
      - '!renovate/**'
  workflow_dispatch:

permissions: {}

jobs:
  dev-release:
    if: vars.DEFINITION_PUBLISH_ENABLED == 'true' && github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/heads/preview/')
    uses: Illustration-innovators/illustrations-kit/.github/workflows/publish-dev.yml@v<version>
    permissions:
      contents: read
      id-token: write
    with:
      dev-role-arn: ${{ vars.DEFINITION_DEV_PUBLISH_ROLE_ARN }}
      aws-region: ${{ vars.DEFINITION_AWS_REGION }}
      bucket: ${{ vars.DEFINITION_BUCKET }}
```

Exactly this form: the job's `if` as shown (a manual run on `main` or a
preview branch then starts nothing; the called workflow refuses them too),
the six branch patterns in this order, quoted, in block
style, no path filter, no tags, no `concurrency` (the called workflow lets a
newer push cancel an older push's checks, never a manual run a push's, and
nothing a publish that has started);
`workflow_dispatch` may be left out. A repository that also holds screens
adds `typecheck-command: npm run pdf:typecheck` and
`test-command: npm run pdf:test` under `with`, as for `pdf-release.yml`.
Its screens' Dev caller is the UI toolkit's to define; `check-workflows`
accepts the UI toolkit's `publish-release.yml` called from a file with these
same six patterns.

No Dev build is made for `main`, `preview/**`, `gh-readonly-queue/**`,
`dependabot/**` or `renovate/**`. A branch cut before this file was merged
has no Dev workflow: merge `main` into it first.

### Check it

With Typst 0.15.1 installed:

```bash
npx --no-install illustrations sync
npx --no-install illustrations doctor
npm test && npm run typecheck && npx --no-install illustrations build-release
```

## 3. GitHub settings, before any AWS role (developer with admin rights, or maintainer)

1. **Environment** `staging-candidates` (Settings, Environments), with
   deployment branches set to "Selected branches and tags" and only the
   branch `main` in the list.
2. **Variable** `DEFINITION_PUBLISH_ENABLED` set to `false` (Settings,
   Secrets and variables, Actions, Variables).
3. **Ruleset** on the default branch, `main`: pull requests required, the
   check `ci / Set-up, typecheck, tests, release build` required, no force
   push, no deletion.

The template's `scripts/github-setup.sh` does all three. Run it again after
step 4 to set the other variables; it then confirms the environment is still
limited to `main`.

For release channels, also, before the preview role exists:

4. **Environment** `staging-preview-pdfs`, with deployment branches set to
   "Selected branches and tags" and exactly the channels' branches in the
   list: `preview/next`. (`doctor --online` also accepts the single pattern
   `preview/*`, with a note: any other `preview/` branch could then use the
   preview role unless a ruleset restricts who can create `preview/**`
   branches.)
5. **Ruleset** on `preview/next` (or `preview/**`) with the same rules as
   `main`. Without one, anyone with write access can publish
   `<clientKey>--next--*` to staging.

The preview environment is the only thing that keeps a preview branch from
using `main`'s role and the reverse: neither role has a branch rule of its
own.

For Dev builds, also, before the Dev role exists:

6. **Environment** `staging-dev`, with deployment branches set to "Selected
   branches and tags" and exactly two branch rules, both of type branch:
   `*` and `**/*`. No tag rule. `staging-candidates` stays limited to `main`.

The Dev role trusts only `staging-dev`, so this environment is what keeps
tags, and anything but a branch, from publishing Dev builds.

## 4. The publishing role (maintainer)

First confirm step 3.1 on GitHub. With release channels, first also
confirm step 3.4: `doctor --online` reports
`Environment staging-preview-pdfs is limited to preview/next`. Only then
add the channel to the publisher's `channels` in the platform's
configuration: that apply creates the preview role, which trusts the
environment by name. Then add the repository and its client key
to the platform's publisher configuration and apply it. That creates a role
only this repository's `staging-candidates` environment can assume, which
may write only under `definitions/<clientKey>--`, once per file. Record the
repository as the client key's in the portal's registry as well: the portal
refuses a release whose `sourceRepository` is another one.

With Dev builds, first confirm step 3.6 (`doctor --online` reports
`Environment staging-dev is limited to *, **/*`); only then create the
repository's Dev role, which trusts `staging-dev` only and may write only
`definitions/<clientKey>--dev--*`. Its name ends in `-dev`.

Give the developer the role's ARN, the region and the bucket's name. They go
into repository variables, never into a file:

| Variable | Value |
|---|---|
| `DEFINITION_PUBLISH_ROLE_ARN` | this repository's role |
| `DEFINITION_AWS_REGION` | the bucket's region |
| `DEFINITION_BUCKET` | the staging definitions bucket |
| `DEFINITION_PUBLISH_ENABLED` | `true`, set last, when the first release should go out |
| `DEFINITION_PREVIEW_PUBLISH_ROLE_ARN` | with release channels only: the preview role, which only `staging-preview-pdfs` can assume and which may write only `definitions/<clientKey>--<channel>--*` |
| `DEFINITION_DEV_PUBLISH_ROLE_ARN` | with Dev builds only: the Dev role (its name ends in `-dev`), which only `staging-dev` can assume and which may write only `definitions/<clientKey>--dev--*`. Without it, branch pushes publish nothing and say so |

None is a secret, and the workflows use no secrets. Set
`DEFINITION_PREVIEW_PUBLISH_ROLE_ARN` only after `staging-preview-pdfs`
exists, limited to `preview/next`.

## 5. Check the settings (developer)

```bash
npx --no-install illustrations doctor --online
```

It asks npm whether the kit is the latest and, through GitHub's `gh`
command, checks that `illustrata.sourceRepository` is this repository, that
the four variables exist (names only; it never reads a value), that
`staging-candidates` is limited to `main` and that a ruleset applies to the
default branch. When the release workflow runs on `preview/**` it also
checks `DEFINITION_PREVIEW_PUBLISH_ROLE_ARN`, that `staging-preview-pdfs`
is limited to `preview/next` (or, with a note, `preview/*`), and that a
ruleset applies to `preview/next`. With a `publish-dev.yml` caller it checks
that `staging-dev` allows exactly the branch patterns `*` and `**/*`
(wrong patterns always fail; a missing `staging-dev` is a note while
`DEFINITION_DEV_PUBLISH_ROLE_ARN` is not set, and a failure once it is), and
notes when that variable is not set yet.

## 6. The first release (developer, then maintainer)

1. Merge to `main`, or start the release workflow by hand from `main`. The
   log names each file uploaded and the release ID
   (`docs/PUBLISHING.md`, "When a publish fails").
2. In the staging portal, an Illustrata admin checks for new releases, which
   registers it, then connects it to the product and fills in the Coherent
   address of each service.
3. Send a saved case's request to the product and compare the answer and the
   PDF with the saved ones.

## Moving an existing repository onto the kit

For a repository that carries its own copy of the kit in `kit/`:

1. Build every product and note the release IDs.
2. Delete `kit/` and the workflows' helper scripts. Replace `package.json`'s
   dependencies and scripts, `tsconfig.json`'s `include`,
   `vitest.config.ts` and both workflows with the ones above.
3. Change the products' imports to the package (`docs/WORKING.md`, "What to
   import from the kit"). The design suite takes the repository's root:
   `designCaseSuite(repoRoot, "<key>", ...)`, with
   `repoRoot = findProjectRoot(import.meta.url)`.
4. `npx --no-install illustrations sync`, `doctor`, the tests and the build.
   Every release ID must be the one from step 1.
