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
  never changes.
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
    "@illustrata/illustrations-kit": "0.2.0",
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
    uses: Illustration-innovators/illustrations-kit/.github/workflows/client-ci.yml@v0.2.0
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
    uses: Illustration-innovators/illustrations-kit/.github/workflows/publish-release.yml@v0.2.0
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
(`docs/PUBLISHING.md`, "Checks on the workflows").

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

## 4. The publishing role (maintainer)

First confirm step 3.1 on GitHub. Then add the repository and its client key
to the platform's publisher configuration and apply it. That creates a role
only this repository's `staging-candidates` environment can assume, which
may write only under `definitions/<clientKey>--`, once per file. Record the
repository as the client key's in the portal's registry as well: the portal
refuses a release whose `sourceRepository` is another one.

Give the developer the role's ARN, the region and the bucket's name. They go
into repository variables, never into a file:

| Variable | Value |
|---|---|
| `DEFINITION_PUBLISH_ROLE_ARN` | this repository's role |
| `DEFINITION_AWS_REGION` | the bucket's region |
| `DEFINITION_BUCKET` | the staging definitions bucket |
| `DEFINITION_PUBLISH_ENABLED` | `true`, set last, when the first release should go out |

None is a secret, and the workflows use no secrets.

## 5. Check the settings (developer)

```bash
npx --no-install illustrations doctor --online
```

It asks npm whether the kit is the latest and, through GitHub's `gh`
command, checks that `illustrata.sourceRepository` is this repository, that
the four variables exist (names only; it never reads a value), that
`staging-candidates` is limited to `main` and that a ruleset applies to the
default branch.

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
