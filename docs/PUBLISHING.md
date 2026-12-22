# Publishing a release

A release is published by copying its folder to the staging definitions
bucket. Publishing registers nothing and changes nothing the portal serves:
the portal only reads a release after an admin registers it.

`docs/...` is the kit's, this folder; `src/...` is in the kit's own
repository. Setting a repository up for publishing is in
`docs/CLIENT_REPO_SETUP.md`.

## How a release is published

The repository's release workflow (`.github/workflows/release.yml`) runs on
every push to `main` and when started by hand from `main` (and, in a
repository with release channels, on every push to a `preview/<channel>`
branch: below, "Channels"). Pushes to every other branch are Dev builds,
published by a workflow of their own (below, "Dev builds"). It calls the kit's reusable
`publish-release.yml` at the installed kit's tag, and does nothing unless
the repository variable `DEFINITION_PUBLISH_ENABLED` is `true`. One publish
runs at a time per branch. Its two jobs:

1. **Test** (no AWS access). Installs the dependencies
   (`npm ci --ignore-scripts`) and Typst, then runs
   `npx --no-install illustrations doctor` (the workflow rules among its
   checks), `npm run typecheck`, `npm test` and a whole `build-release`,
   which prints design mode. The test runner, Typst and the PDF reader run
   only here, and this build is thrown away.
2. **Publish** (needs the test job; the only jobs with `id-token: write`).
   Two jobs that differ only in when they run, their environment and their
   role, each fixed in the file: `publish` on `main`, environment
   `staging-candidates`, `DEFINITION_PUBLISH_ROLE_ARN`; `publish-preview` on
   a preview branch, environment `staging-preview-pdfs`,
   `DEFINITION_PREVIEW_PUBLISH_ROLE_ARN`. The test job's first step checks
   the target from the branch: any other ref, a channel the kit does not
   know, a missing preview role, a preview role equal to `role-arn`, or one
   whose name does not end in `-preview` stops the run before any
   repository code runs. These catch mistakes; the boundary is each role's
   trust in its own environment and that environment's branch rule.
   Nothing is passed to a publish job from the test job: it builds
   its own release. In order, before the step that assumes the role:
   1. checks out the commit, with the full history so that
      `origin/<branch>` is the branch's head as it is now;
   2. stops unless the run is on `main` or a `preview/` branch and its
      commit (`GITHUB_SHA`) is that branch's head, so a re-run of an old
      run, or a run a later push overtook, never publishes a release that
      the branch has moved on from;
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
   6. checks that its inputs, the repository variables, are set (on a
      preview branch, `DEFINITION_PREVIEW_PUBLISH_ROLE_ARN` instead of
      `DEFINITION_PUBLISH_ROLE_ARN`).

   Only then does it assume the role in `DEFINITION_PUBLISH_ROLE_ARN` (on a
   preview branch, `DEFINITION_PREVIEW_PUBLISH_ROLE_ARN`) and run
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
   `GITHUB_REPOSITORY`. It refuses a release built for another channel
   than its own (below, "Channels"), and in GitHub Actions it publishes
   only on `main` or a preview branch.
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
- `main`'s role may read and write only under `definitions/<clientKey>--*`
  for this repository's client keys, and not under any channel's names; a
  preview channel's role only under `definitions/<clientKey>--<channel>--*`.
  A release for another client key or channel is refused with a 403.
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
to the bucket is not set up: each role trusts only one of the repository's
environments.

## Channels

`main` publishes every product under its plain definition key,
`<clientKey>--<productKey>`, exactly as before channels existed. A
repository may also publish work that is not finished to staging from a
**preview branch**, `preview/<channel>`. Normally there is one,
`preview/next`. It publishes the same products as
`<clientKey>--<channel>--<productKey>`:

| The run is on | It publishes | Environment (deployment branches) | Role |
|---|---|---|---|
| `main` | `acme--myga` | `staging-candidates` (`main`) | `DEFINITION_PUBLISH_ROLE_ARN` |
| `preview/next` | `acme--next--myga` | `staging-preview-pdfs` (`preview/next`) | `DEFINITION_PREVIEW_PUBLISH_ROLE_ARN` |
| anything else | nothing | | |

- **The name.** The channel is written right after the client key.
  `clientKey` and `productKey` in `release.json` stay plain; only
  `definitionKey`, the folder and the bucket prefix
  `definitions/<definitionKey>/<releaseId>/` carry it. `contract.json`
  holds the whole `definitionKey`, so a channel's release never has the
  release ID of `main`'s from the same commit. A build on `main` is the same,
  byte for byte, as before.
- **Where the channel comes from.** In GitHub Actions, only the branch the
  run is on (`GITHUB_REF`); nothing a caller passes can choose it. The
  workflow picks the environment and the role from the branch, and
  `build-release`, `publish` and `doctor` read the channel from it
  (`--channel` is refused there). A run on any other ref, a pull request
  or a tag included, builds plain names and never publishes.
- **Known channels.** The kit builds only the channels the portal knows:
  `next`. A push to a preview branch with another name fails CI, and
  publishes nothing.
- **Kept apart.** Each role trusts only its own environment, and each
  environment allows only its branches: that is the boundary. In AWS,
  `main`'s role is denied at least the names of the channels configured
  for its publisher, and the preview role may write only its channels'
  names, so a wrong pairing fails there too.
- **The preview environment's branches.** List exactly the channels'
  branches (`preview/next`); `doctor --online` checks it. The pattern
  `preview/*` is accepted with a note: any other `preview/` branch could
  then use the preview role (still only for the names it may write), even
  when `preview/next` is protected, unless a ruleset restricts who can
  create `preview/**` branches.
- **A ruleset on `preview/next`.** Without one, anyone with write access
  can push to it, and so publish `<clientKey>--next--*` to staging.
  `doctor --online` reports a preview branch with no ruleset.
- **What production refuses.** Every channel name, wherever a release
  enters production. A channel release is for a staging set-up that shows
  unfinished work (the portal's "Next" set-up); what ships is built again
  on `main` under the plain name.
- **Without the preview set-up.** A push to a preview branch fails in the
  test job ("the caller passes no preview-role-arn"), and `publish-preview`
  is skipped by its `if`. Whether GitHub creates an environment for a job
  skipped that way has not been verified, so create `staging-preview-pdfs`
  with its branch rule before the preview role exists, as for `main`.
- **Locally.** `build-release`, `publish` and `doctor` take
  `--channel <name>` and print the names they use; without it, plain
  names. They never read the current git branch, so the same command gives
  the same names everywhere. The workbench and `print` are not affected.

```bash
npx --no-install illustrations build-release --channel next --out /tmp/next
npx --no-install illustrations publish /tmp/next --check --channel next
```

The callers for a repository with channels, and the settings they need, are
in `docs/CLIENT_REPO_SETUP.md`, "Release channels".

**Adding a channel.** In this order: the portal learns it (its list of known
channels, live in staging and production); the publisher's channels in
the platform's AWS configuration; then one reviewed line in the kit's
`KNOWN_CHANNELS` (`src/channels.ts`) and a kit release; then the branch
`preview/<channel>`. The environment `staging-preview-pdfs` and its role
serve every channel of the repository.

**Where a release came from.** Plain and `next` releases do not say which
branch, run or repository ID published them; their channel is read from
`definitionKey`. Only a Dev build writes `source` (below). Which branch a
`main` build's merge brought in is not recorded either: the portal refuses
fields it does not know, so the planned optional `mergedFrom`
(`{ "commit", "ref" }`) waits for the portal to accept it.

## Dev builds

Every push to a branch other than `main` (and other than `preview/**`)
publishes a **Dev build** of every product to staging, so the client's work
in progress can be tried in the portal before it is merged.

1. **Branch.** Make a branch from `main` and push. Name it plainly: the
   name shows in GitHub, in the portal and on the client's screen, so never
   put a client person's name or data in it (or in a commit title).
2. **Build.** The repository's Dev workflow (`.github/workflows/pdf-dev.yml`,
   calling the kit's `publish-dev.yml`) runs the checks and tests, then
   builds and publishes every product, changed or not, as
   `<clientKey>--dev--<productKey>` (for example `acme--dev--myga`). That
   takes a few minutes; the run's summary then says: `In the staging
   portal, open the client's Dev tool and press "Switch to branch…", or,
   for a client with PDF products only, open the Dev product and press
   "Change release", then pick <branch>.`
3. **Switch.** In the staging portal, open the client's Dev tool and press
   "Switch to branch…", or, for a client with PDF products only, open the
   Dev product and press "Change release", then pick the branch. A Dev
   tool's screens and PDF products move to that branch's builds together. Push again and use
   "Update to newest build of `<branch>`". A Dev tool may be shared: after
   checking a hotfix on one, switch it back to the branch it was on.
4. **Release.** When the client approves, merge the branch into `main`.
   `main`'s release workflow publishes the plain names as always, and staff
   take that build through staging to production. A Dev build never reaches
   production: production refuses every `--dev--` name.

| The run is on | It publishes | Environment (deployment branches) | Role |
|---|---|---|---|
| `main` | `acme--myga` | `staging-candidates` (`main`) | `DEFINITION_PUBLISH_ROLE_ARN` |
| any other branch, `fix-rounding` | `acme--dev--myga` for `fix-rounding` | `staging-dev` (`*`, `**/*`, branches only) | `DEFINITION_DEV_PUBLISH_ROLE_ARN` |
| a tag, a pull request, a fork | nothing | | |

No Dev build is made for `main`, `preview/**`, `gh-readonly-queue/**` (the
merge queue), `dependabot/**` or `renovate/**`, nor on a manual run from
`main` or a preview branch. A branch cut before the Dev workflow was merged
has no Dev workflow yet: merge `main` into it first.

- **One name, one release per branch.** Every branch publishes under the
  same Dev name; which branch a release is for is inside it. A Dev release
  holds one more file, `assets/build-source.json`, exactly
  `{"version":1,"ref":"refs/heads/<branch>"}` and a line break, and is in
  the release ID like every file. So two branches with the same files give
  two releases, and pushing the same branch again with nothing changed gives
  the same release ID. Only the branch is in it: never a commit, a time or
  a run.
- **Pushing again.** Every push publishes every product. A product whose
  files are the same as an earlier build of the branch is found already
  there, and nothing is uploaded; its run and the run's summary say
  `Same as build <N>: nothing new to publish. In the portal, switch to
  branch <branch> and pick build <N>.` (or, when the earlier release has no
  build number, `Already published: nothing new to publish. In the portal,
  switch to branch <branch> and check the commit it shows.`). The first
  `release.json` is kept; the new run's commit, build and `source` are not
  written. So after undoing work on a branch, the branch's newest build in
  the portal is not its latest push: pick build N explicitly.
- **`source`.** A Dev release's `release.json` ends with `source`:
  `{ "channel": "dev", "ref": "refs/heads/<branch>", "repositoryId",
  "runId", "runAttempt" }` from the GitHub run. It is in no hashed file, and
  a release already published is compared without it (as without `build`
  and `sourceCommit`). Plain and `next` releases have none.
- **Branch names.** The portal's rule, which the kit applies before
  anything is uploaded: 1 to 200 characters, not `main`, not under
  `preview/`, and no control, invisible formatting, text-direction or line
  separator character. A refused name fails the run: `Branch "<name>"
  cannot publish a Dev build: <reason>. Rename the branch and push again.`
  (for a tag or another ref that is not a branch, the whole ref is shown)
  Such characters are shown as `\u{hex}` in every message. Branch names
  are compared as exact strings, with no Unicode normalisation and no case
  folding: `Fix-Rounding` and `fix-rounding` are two branches with two
  releases. GitHub's concurrency groups may treat names that differ only in
  letter case as one, so such branches may cancel or wait for each other's runs.
  `gh-readonly-queue/**` (the merge queue's), `dependabot/**` and
  `renovate/**` branches do not run the Dev workflow at all.
- **Commit titles.** A Dev build's summary (its commit title) drops those
  same characters instead of failing, so an emoji or a pasted direction mark
  in a title is harmless.
- **Overtaken or deleted.** Before it checks anything out, the publish job
  asks GitHub for the branch's head (reading the repository first, so a
  404 for the branch means the branch is gone, not that access is
  missing). If the branch was deleted (for example on merge) or has moved
  on to another commit, the job ends green with the notice "Dev build not
  published" and publishes nothing; no later step, and none with
  credentials, runs. Any other answer
  from GitHub fails the job.
- **A newer push or manual run.** A newer push cancels an older push's
  checks and build, and a newer manual run an older manual run's; a manual
  run never cancels a push's checks and build, nor a push a manual run's. A
  publish that has started is never cancelled. Publishes, from pushes and
  manual runs together, are queued per branch, and a run whose commit is no
  longer its branch's head publishes nothing, so an older commit's build
  never lands after a newer one's. GitHub keeps one waiting publish per
  branch: a newer one, manual runs included, replaces it. A manual run
  reports no publication, so while a push's publish is waiting, do not start
  one; if it was replaced, re-run the push's run.
- **Not set up yet.** Until the repository variable
  `DEFINITION_DEV_PUBLISH_ROLE_ARN` exists, each push only shows the notice
  "Dev build not published" (the caller passes no `dev-role-arn`, or the
  variable it passes is empty), and nothing is checked or published;
  nothing fails. Create the environment
  `staging-dev` first (`docs/CLIENT_REPO_SETUP.md`, step 3), then the Dev
  role, then the variable.
- **Kept apart.** The Dev role trusts only `staging-dev`, and may write
  only `definitions/<clientKey>--dev--*`; `main`'s role may not write
  `--dev--` names. A Dev release's file paths may not hold `--dev--` or
  `--next--` (the Dev build refuses them). Plain and `next` builds are not
  checked for this: the bucket's patterns are anchored to the release name.
- **Locally.** `--channel dev --branch <name>` builds a Dev release for a
  branch, with the release ID CI will give it; the current git branch is
  never read. A local Dev release has no `source`, so it cannot be
  published from your machine, and `publish --check` on it always fails for
  that reason. Check a local Dev build with `verify-release` instead:

```bash
npx --no-install illustrations build-release --channel dev --branch fix-rounding --out /tmp/dev
npx --no-install illustrations verify-release /tmp/dev/<definitionKey>/<releaseId>
```

In GitHub Actions the workflow passes `--channel dev` and the branch is the
run's own (`GITHUB_REF`); `--channel dev` is refused on `main`, on
`preview/**`, and on anything that is not a branch. The caller and the
settings are in `docs/CLIENT_REPO_SETUP.md`, "Dev builds".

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

- **"main is now at ..." (or "preview/next is now at ...").** A later
  commit reached the branch after this run started, or this is a re-run of
  an old run. Nothing was built or published, and the run for the branch's
  head publishes. This is expected when two pushes land close together.
- **"Only main and preview/<channel> publish".** The run is on another
  branch or a tag. Nothing was published.
- **"is not a known release channel".** The run is on a preview branch
  whose channel the kit does not build (above, "Channels").
- **"is built for channel ..., but this publishes ...".** A release built for
  one channel was given to a publish for another. Build it again on the
  branch that publishes it.
- **"the caller passes no preview-role-arn".** A push to a preview branch,
  in a repository without the preview set-up (`docs/CLIENT_REPO_SETUP.md`,
  "Release channels").
- **"Publishing stopped at ...".** One release failed; the lines after it
  say which releases were published completely and which were not
  started, and the line before is the cause (below).
- **It stopped part of the way through.** Some files are in the bucket and
  `release.json` is not, so the release cannot be registered. Re-run the
  failed run's jobs (or start the workflow from `main` again), as long as
  the run's commit is still its branch's head. Files already there are checked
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
- **Assuming the role fails.** The environment is not the branch's
  (`staging-candidates` for `main`, `staging-preview-pdfs` for a preview
  branch), the role variable holds the other role, or the stack has not
  been applied.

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

- `ci.yml` runs on every pull request and every push to `main` (or to
  `main` and `preview/**`), with no `paths`, `branches` or `types` filter
  on pull requests, and its one job, named `ci`, calls `client-ci.yml` with
  exactly `contents: read`. The job's name is part of the required check's
  name;
- `release.yml` runs only on a push to `main` (no path filter) and by hand,
  has no `concurrency` of its own, and its one job, named `release`, calls
  `publish-release.yml` with exactly `contents: read` and
  `id-token: write`, the `DEFINITION_PUBLISH_ENABLED` switch and the three
  `DEFINITION_*` variables as its inputs. With release channels it runs on
  a push to `main` and `preview/**` (in that order, block style), by hand
  optionally, and adds exactly
  `preview-role-arn: ${{ vars.DEFINITION_PREVIEW_PUBLISH_ROLE_ARN }}`;
  `preview-role-arn` is refused without the `preview/**` trigger, and an
  `ILLUSTRATA_*` variable (the screens' settings) as any of its inputs;
- `ci.yml` may leave out `concurrency`, or set it to
  `group: ci-${{ github.ref }}` or `group: pdf-ci-${{ github.ref }}` (for
  a repository whose screens' CI caller uses `ci-`), with
  `cancel-in-progress: true`;
- the optional Dev caller (`pdf-dev.yml`, at most one) runs on a push with
  exactly the branches `'**'`, `'!main'`, `'!preview/**'`,
  `'!gh-readonly-queue/**'`,
  `'!dependabot/**'`, `'!renovate/**'` (in that order, block style; no
  `paths`, no `tags`) and optionally by hand, has no `concurrency`, and its
  one job, named `dev-release`, calls `publish-dev.yml` with exactly
  `contents: read` and `id-token: write`, the `DEFINITION_PUBLISH_ENABLED`
  switch and exactly
  `dev-role-arn: ${{ vars.DEFINITION_DEV_PUBLISH_ROLE_ARN }}`,
  `aws-region` and `bucket` from their `DEFINITION_*` variables;
- all at the tag of the installed kit, `v<version>`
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
  (`on: push: branches: - main`), or to `main` and `preview/**` for
  release channels, or to the Dev branches (the six patterns of the kit's
  Dev caller), with no other branch or filter, and, optionally,
  `workflow_dispatch`: no `pull_request`, `schedule` or other trigger, and
  not by hand alone. Its preview role (`preview-role-arn`) is an
  `ILLUSTRATA_*` variable like its others, never a `DEFINITION_*` one.

That is all this check covers. A manual run can start from any branch, so
the remaining guard for the UI publish job is the GitHub environment its
role trusts, limited to `main` (the same rule as `staging-candidates` for
the PDF products), or for its preview role `staging-preview-screens`,
limited to the preview branches. The UI toolkit's other reusable workflows are refused;
`pr-screenshots.yml` is not needed, because the UI toolkit's
`client-ci.yml` takes the screenshots.

No other job may hold cloud credentials (`id-token: write`,
configure-aws-credentials or a `role-to-assume`): only the jobs that call
the kit's `publish-release.yml` and `publish-dev.yml`, and jobs that call
the UI toolkit's. No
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

### Checking a Live build after a revert

For each product the main publish job summary gives the stored release ID,
whether it was published or reused, and its original build number when known.
Match that ID in the staging portal before connecting the product. A revert
can restore an older release even when a newer upload is still visible.
Publishing alone leaves the current pin in place.

### Optional publication history

The reusable workflows forward the caller repository variable `ILLUSTRATA_PUBLICATION_BUCKET` only on Live and Dev push publish steps. An empty or absent variable disables tracking. Upgrade both the workflow and the installed toolkit before enabling it.

Set `ILLUSTRATA_PUBLICATION_BUCKET` on the GitHub Actions branch push publish
step only after the platform team provisions the separate staging bucket,
scoped role permissions and reader. Leave it unset for older workflows,
preview channels, manual dispatches and local use. After read-back the publisher emits a GitHub notice with the component, release ID and reuse result for comparison with the stored record. Tracking requires the
workflow and matching push identity from GitHub Actions.

After verifying each component the publisher writes one version 1 record at
`v1/<repository-id>/<live|dev>/<screen|pdf>/<release-name>/<run-id>/<attempt>.json`.
This records the run and the stored release ID even when the bytes were reused.
The record cannot select a build or approve it. A failed record write or
read-back fails the publish step. The artifact can already exist. Check the
reported ID and rerun the failed job while its commit is current. A new attempt
has its own record. Never overwrite a record to resolve a conflict.
