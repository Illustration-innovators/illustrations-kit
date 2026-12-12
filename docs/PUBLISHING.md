# Publishing a release

A release is published by copying its folder to the staging definitions
bucket. Publishing registers nothing and changes nothing the portal serves:
the portal only reads a release after an admin registers it.

`docs/...` is the kit's, this folder; `src/...` is in the kit's own
repository. Setting a repository up for publishing is in
`docs/CLIENT_REPO_SETUP.md`.

## How a release is published

The repository's release workflow (`.github/workflows/release.yml`) runs on
every push to `main` and when started by hand from `main`. It calls the
kit's reusable `publish-release.yml` at the installed kit's tag, and does
nothing unless the repository variable `DEFINITION_PUBLISH_ENABLED` is
`true`. One publish runs at a time. Its two jobs:

1. **Test** (no AWS access). Installs the dependencies
   (`npm ci --ignore-scripts`) and Typst, then runs
   `npx --no-install illustrations doctor` (the workflow rules among its
   checks), `npm run typecheck`, `npm test` and a whole `build-release`,
   which prints design mode. The test runner, Typst and the PDF reader run
   only here, and this build is thrown away.
2. **Publish** (needs the test job; the `staging-candidates` environment;
   the only job with `id-token: write`). Nothing is passed to it from the
   test job: it builds its own release. In order, before the step that
   assumes the role:
   1. checks out the commit, with the full history so that `origin/main` is
      main's head as it is now;
   2. stops unless the run's commit (`GITHUB_SHA`) is main's head, so a
      re-run of an old run, or a run a later push overtook, never publishes
      a release that main has moved on from;
   3. installs with `npm ci --ignore-scripts` (no dependency's install
      script runs);
   4. builds every product's release from this checkout with
      `npx --no-install illustrations build-release --out "$RUNNER_TEMP/releases" --skip-design-print`,
      which runs the kit, tsx (with its own dependencies, an esbuild of its
      own among them), esbuild, TypeScript's parser and the repository's
      products, and loads no other installed package. The build checks each
      product's design-mode models (`docs/FORMAT.md`, "Design mode") but
      does not print them: this job has no Typst, and the test job has
      printed them;
   5. checks them as the publisher will
      (`npx --no-install illustrations publish "$RUNNER_TEMP/releases" --check`);
   6. checks that its inputs, the repository variables, are set.

   Only then does it assume the role in `DEFINITION_PUBLISH_ROLE_ARN` and
   run
   `npx --no-install illustrations publish "$RUNNER_TEMP/releases" --bucket "$DEFINITION_BUCKET"`,
   which runs the kit and the `aws` command, and no product code.

   A failed step stops the job, so the configure-aws-credentials step runs
   only after the build and the checks pass. That is an order of steps,
   not a boundary: `id-token: write` is granted to the whole job, so every
   step, from the checkout on, can ask GitHub for an OIDC token, and any
   code a step runs (git, npm, the kit, tsx, esbuild, TypeScript and the
   repository's products) could use it to assume the role before the
   checks have run. What keeps other code out is that the job runs only
   the steps listed above: no dependency's install script runs, nothing is
   fetched to run (`npx --no-install`), and the kit's own tests allow this
   job only these exact run lines and environment variables. Review a
   change to the repository's dependencies with that in mind.

The source commit in `release.json` (`src/source.ts`) is HEAD only when
the working tree has no changed or untracked file (ignored files such as
`node_modules/` do not count) and, in GitHub Actions, HEAD equals
`GITHUB_SHA`. Otherwise it is `null`. So a release built after anything
changed the checkout is never labelled with the run's commit.

The source repository in `release.json` is `illustrata.sourceRepository`
from `package.json`. In GitHub Actions the build, `publish --check` and
`publish` refuse a release whose source repository is not exactly the
repository the run is for (`GITHUB_REPOSITORY`), because it could not be
corrected later (below, "A release published with the wrong repository").

The publisher (`src/publish.ts`) takes one release folder, or a releases
root holding one `<definitionKey>/<releaseId>/` folder per product (a
definition key folder with two releases, or anything else in the root, is
refused). It checks every release in the root before the first request,
then publishes them one at a time, by definition key. For each release:

1. Re-reads the release folder before any request: `release.json` must be in
   canonical form (every key in the contract's order, two-space indent, a
   trailing newline); every file's size, SHA-256 and content type must
   match; no file may be missing or extra; the release ID must be the
   SHA-256 of the file list; the folders must be named
   `<definitionKey>/<releaseId>`. `release.json` may be schemaVersion 1 or 2
   (`docs/FORMAT.md`), with `runtime.contract` equal to it and, for 2, valid
   services and runs and their order lists (`serviceOrder`, `runOrder`), and
   any `outputNames` (the rename table from `response.ts`, `docs/FORMAT.md`,
   "Renaming outputs"): only next to `workbook`, valid, keys sorted; and any
   `responseData` (the model values the JSON answer returns,
   `docs/FORMAT.md`, "Returning model values"): only on an operation, last,
   valid, keys sorted. It also checks that `contract.json` carries, and
   agrees with `release.json` on, `schemaVersion`, `definitionKey`,
   `contractVersion`, each operation's workbook inputs and outputs and
   `outputNames` (version 1) or runs and `runOrder` (version 2) and its
   `responseData` (both), the services, with their `outputNames`, and
   `serviceOrder` (version 2), `documents`, `constants` and `derivations`,
   and that each operation has its `request` and `model` (`contract.json`
   carries these so that they are part of the release ID).
2. Refuses a release whose `sourceCommit` is `null` (built with changed or
   untracked files, from a HEAD that is not `GITHUB_SHA`, or with no
   commit). In GitHub Actions it also refuses a release whose
   `sourceCommit` is not `GITHUB_SHA`, or whose `sourceRepository` is not
   `GITHUB_REPOSITORY`.
3. Uploads each file in the order of the file list to
   `definitions/<definitionKey>/<releaseId>/<path>`, as one `PutObject` with
   `If-None-Match: *`, its SHA-256 checksum, the content type from the file
   list and `Cache-Control: private, max-age=31536000, immutable`.
4. After each upload, reads the object's metadata and checks its SHA-256,
   size and content type. If the key already held an object (S3 answers
   `PreconditionFailed`), the same check decides: a matching object counts as
   done; any other object stops the publish.
5. Uploads `release.json` last, then reads it back and compares it. If a
   `release.json` is already there for the same release ID, it is accepted
   when it differs from ours only in `sourceCommit` and `build` (the same
   files built by another run). Every other field of `release.json` is also
   in a hashed file, so a difference there means a different release ID,
   with one exception: `sourceRepository` is in no hashed file. A
   `release.json` published earlier with another source repository stops
   the publish.

If a release fails, the run stops there and fails. Its error names the
releases published completely, the one that did not finish and those not
started. A re-run finishes them: what is already there is checked and
counted as done.

It reaches S3 through the `aws` command line. The bucket and the role set
what is allowed, and the publisher works to it:

- Objects under `definitions/` cannot be overwritten or deleted, and writes
  without `If-None-Match: *` and multipart uploads are refused.
- The role may read and write only under `definitions/<clientKey>--*` for this
  repository's client keys. A release for another client key is refused with
  a 403.
- The role cannot list. Reading a missing object therefore answers 403, not
  404. The publisher never reads first to find out whether something exists;
  it writes, and a 403 on reading back is always a failure.

To check a release locally without uploading:

```bash
npx --no-install illustrations build-release
npx --no-install illustrations publish dist/releases/<definitionKey>/<releaseId> --check
```

(`dist/releases` keeps earlier builds, so check one release folder there,
or build into an empty folder with `--out` and check that.)

A local build is publishable only from a clean working tree. Local publishing
to the bucket is not set up: the role trusts only the repository's
`staging-candidates` environment.

## What the portal does next

Nothing happens on its own. In the staging admin, an Illustrata admin checks
the bucket for new releases, which registers them, and then connects a
release to a product (a pin). Registration reads `release.json` and the
stored files and checks every size and SHA-256, the release ID, the
definition key, that the client key is an existing active client, and that
`sourceRepository` is the repository recorded for that client key. The
portal gives each registered release its short number (v1, v2). A release
without `release.json` is not complete, so a publish that stopped half-way
is never registered.

## When a publish fails

The run's log names each file as `uploaded` or `already there`, then the
error.

- **"main is now at ...".** A later commit reached `main` after this run
  started, or this is a re-run of an old run. Nothing was built or
  published, and the run for main's head publishes. This is expected when
  two pushes land close together.
- **"Publishing stopped at ...".** One release failed; the lines after it
  say which releases were published completely and which were not
  started, and the line before is the cause (below).
- **It stopped part of the way through.** Some files are in the bucket and
  `release.json` is not, so the release cannot be registered. Re-run the
  failed run's jobs (or start the workflow from `main` again), as long as
  the run's commit is still main's head. Files already there are checked
  and counted as done, and the rest are uploaded. Nothing has to be cleaned
  up; nothing can be deleted anyway.
- **"already holds a different object".** Something other than this release
  was written at that key. Nothing can replace it. Do not change the release
  to work round it; report it to an Illustrata maintainer.
- **"upload refused (403)".** The role does not allow that key: the client key
  is not one the stack lists for this repository, or the role variable is
  wrong.
- **"Cannot read ... back (403)".** The object the publisher just wrote, or
  found, cannot be read. Check the role variable and the stack's publisher
  entry, then re-run.
- **"another upload to the same key is in progress".** Two runs published at
  once. Wait for the other run to finish, then re-run.
- **"sourceCommit is null" or "not from the commit being built".** The
  release the publish job built is not exactly this run's commit: a file
  in the checkout changed or appeared before the build. Find what wrote it;
  nothing in the publish job should.
- **"sourceRepository is ..., but this is ...".** `package.json` names
  another repository (often the template's, or the name before a rename).
  Correct `illustrata.sourceRepository` and merge. Nothing was published.
- **"already published with sourceRepository ...".** Below, "A release
  published with the wrong repository".
- **The inputs check fails.** Set the missing repository variables.
- **Assuming the role fails.** The environment is not `staging-candidates`,
  the run is not on `main`, or the stack has not been applied.

## A release published with the wrong repository

`release.json` is written once and `sourceRepository` is not part of the
release ID. If a release was published with the wrong repository name, the
portal refuses to register it, and publishing the same files again with the
right name finds the old `release.json` and stops ("already published with
sourceRepository ..."). The checks in GitHub Actions prevent this; it can
still be met after a repository is renamed or moved.

Nothing in the bucket can be changed, so the product needs a new release ID:

1. Correct `illustrata.sourceRepository` in `package.json` (and tell an
   Illustrata maintainer, who keeps the portal's record of which repository
   publishes the client key, and the publishing role).
2. Make a change that is part of the release and changes nothing a caller
   or a reader of the pages sees: reword the `reason` of one constant or
   derivation in each affected product's `product.ts` (or, for a product
   that declares none, a `description` in its request schema).
3. Build, check that each product's release ID changed and that only
   `contract.json` differs, merge, and register the new releases.

The old releases stay in the bucket, unregistered.

## Checks on the workflows

`npx --no-install illustrations check-workflows` (part of `doctor`, which CI
and the release's test job run) reads `.github/workflows/` with a YAML
parser. The repository's two callers must be exactly as
`docs/CLIENT_REPO_SETUP.md` shows them. Only the workflow's `name`,
comments, the order of keys and, in `ci.yml`, leaving out `concurrency` are
free:

- `ci.yml` runs on every pull request and every push to `main`, with no
  `paths`, `branches` or `types` filter on pull requests, and its one job,
  named `ci`, calls `client-ci.yml` with exactly `contents: read`. The
  job's name is part of the required check's name;
- `release.yml` runs only on a push to `main` (no path filter) and by hand,
  has no `concurrency` of its own, and its one job, named `release`, calls
  `publish-release.yml` with exactly `contents: read` and
  `id-token: write`, the `DEFINITION_PUBLISH_ENABLED` switch and the three
  `DEFINITION_*` variables as its inputs;
- `ci.yml` may leave out `concurrency`, or set it to
  `group: ci-${{ github.ref }}` or `group: pdf-ci-${{ github.ref }}` (for
  a repository whose screens' CI caller uses `ci-`), with
  `cancel-in-progress: true`;
- both at the tag of the installed kit, `v<version>`
  (`npx --no-install illustrations sync` sets it);
- either may add `typecheck-command` and `test-command` under `with`, as
  literal text without `${{ }}`. Only the job without AWS access runs them.

A repository that also holds screens may call the UI toolkit's
(`@illustrata/client-sdk`) two documented reusable workflows, from any
number of jobs and files:

- `Illustration-innovators/client-sdk/.github/workflows/client-ci.yml@v<version>`
- `Illustration-innovators/client-sdk/.github/workflows/publish-release.yml@v<version>`

where `<version>` is the installed UI toolkit's (`node_modules`, or else the
exact version `package.json` pins; with neither, the call is refused). Their
inputs (`with`) belong to the UI toolkit, and a change to them must not need
a release of this kit, so this check does not judge what they are. It only
guards against one mistake, handing a UI publish job the PDF side's role,
region, bucket or switch: each input of a publish call must be literal text
(no `${{`) or exactly `${{ vars.<NAME> }}` with a name that does not start
with `DEFINITION_` (any letter case), and nothing in the job's `strategy`
may name a `DEFINITION_` variable. That is a mistake guard; what the role
trusts is the boundary. What it does check on these calls:

- the tag, `v<version>`;
- the job's keys: only `name`, `if`, `needs`, `uses`, `with`,
  `permissions`, `strategy` and `concurrency`;
- no secrets anywhere;
- permissions by name, never `write-all` and never `id-token` at workflow
  level; no `id-token: write` on the CI call;
- a file with a publish call runs only on a push to `main`
  (`on: push: branches: - main`, no other branch or filter) and,
  optionally, `workflow_dispatch`: no `pull_request`, `schedule` or other
  trigger, and not by hand alone.

That is all this check covers. A manual run can start from any branch, so
the remaining guard for the UI publish job is the GitHub environment its
role trusts, limited to `main` (the same rule as `staging-candidates` for
the PDF products). The UI toolkit's other reusable workflows are refused;
`pr-screenshots.yml` is not needed, because the UI toolkit's
`client-ci.yml` takes the screenshots.

No other job may hold cloud credentials (`id-token: write`,
configure-aws-credentials or a `role-to-assume`): only the job that calls
the kit's `publish-release.yml` and jobs that call the UI toolkit's. No
other reusable workflow may be called.

A repository may have small workflows of its own. In every workflow the
check refuses an action not pinned to a full commit SHA with a `# vX.Y.Z`
comment, `id-token` at workflow level, `write-all`, a secret, a
`pull_request_target` trigger, the kit's command run through npx without
`--no-install`, and a key twice in one mapping.

It fails closed: anything it does not understand fails too. That includes
flow-style YAML (`- {uses: ...}`, `branches: [main]`; only an empty `{}` or
`[]` is allowed, so write lists in block style), anchors and aliases, a
second YAML document, keys it does not know on a job or a step, `defaults`,
a step `shell` other than bash, local actions (`./...`), Docker actions and
images (`docker://`, `container`, `services`), permissions written as one
word, and triggers other than push, pull_request, workflow_dispatch and
schedule.

Typst 0.15.1 is installed in CI by the kit's `scripts/install-typst.sh`,
from Typst's GitHub release, with the archive's SHA-256 checked before it is
unpacked.
