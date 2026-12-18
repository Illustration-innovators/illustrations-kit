# Rules for changing the kit

Every client's illustrations repository builds its releases with this
package. A change here reaches each of them when it upgrades, and what they
build prints financial figures. Read this file before changing anything.

## What lives where

| Path | What it is | Risk of a change |
|---|---|---|
| `src/num.ts`, `src/design.ts` | Bundled into every product's `logic.mjs` | Highest: every release ID, and how numbers round and print |
| `src/release.ts`, `src/bundle.ts`, `src/runs.ts`, `src/output-names.ts`, `src/response-data.ts`, `src/review.ts` | What a release holds, and its checks | The portal validates the same format strictly |
| `src/placeholders.ts`, conditions, `caseFor`, `fillRevealedSamples` | Design mode's algorithm | The portal has the same one; both run the shared vectors |
| `src/publish.ts`, `src/source.ts`, `src/channels.ts`, `.github/workflows/publish-release.yml`, `.github/workflows/publish-dev.yml` | Publishing, and which name and role a branch publishes with | Security |
| `src/check-workflows.ts`, `src/doctor.ts`, `src/sync.ts`, `src/import-fence.ts` | What client CI enforces | Can stop every client's CI |
| `src/layout.ts` | Where products are (`illustrata.productsFolder`) and the import fence's settings | The folder's name is in `logic.mjs`, so in every release ID |
| `src/testing.ts`, `src/design-suite.ts`, `src/vitest.ts`, `src/types.ts` | What client repositories import | Removing or narrowing anything is breaking |
| `typst/review.typ` | Copied into every reviewed document, so part of those releases | Changes release IDs when clients copy it |
| `docs/AGENTS_SHARED.md` | Copied into every client's `AGENTS.md` | Changes what every client's agents are told |
| `bin/`, `src/cli.ts`, `scripts/build.mjs` | The command line and the build of `dist/` | |
| `tests/sample-*/` | Made-up products, each laid out as a client repository | |

`docs/` is written for client repositories and ships in the package. Rules
for this repository belong in this file, and releasing in `README.md`.

## Rules

### Byte stability

`logic.mjs` is hashed into the release ID, and it contains `num` and
`design`. A release ID that changes without a reason makes every client
re-verify every product.

- Do not change the code of `src/num.ts` or `src/design.ts`, or the comments
  inside the `format` object (esbuild keeps comments inside an object),
  unless the change is worth a major version. Comments outside are free.
- esbuild's version decides bytes. It is an exact dependency, and the build
  refuses to run with another. Upgrading it is a major version unless the
  golden IDs and real products prove otherwise.
- `dist/*.js` is written by esbuild one file at a time, never by tsc, whose
  line breaks end up in `logic.mjs`.
- The kit's modules are labelled `// kit/<name>.ts` in the bundle. That
  label is now part of the format; do not "correct" it.
- `package.json` has no `sideEffects` field, which would change what esbuild
  keeps.
- `tests/golden.ts` pins the samples' release IDs. If one changes, either
  the sample changed, or every client's IDs change. Never update it just to
  pass. Before releasing a change to anything in the first two rows above,
  also build a real client repository before and after and compare its IDs.

### What is a major version

Anything that changes the bytes of a release, the release format, or what a
repository must do to keep working: removing or renaming an export, command,
option or workflow input; a new check that existing repositories fail.
Before 1.0, use a minor for these and start the changeset with "Breaking".

### The portal first

The portal refuses a release it does not understand. For a change to
`release.json`, `contract.json`, `review.json`, the model rules or design
mode: the portal learns it and is live, then the kit writes it. The
changeset names the portal change. Never loosen a check here because the
portal would accept more.

`tests/design-review-vectors.json` is the vector file the portal tests too,
without the entries that hold a real product's `review.json` (this
repository is public). The whole file is checked against the installed kit
in a private repository. Never edit it here: the platform's file changes
first, then this copy and its pinned SHA-256.

### How the command is written

Every document, message and workflow says `npx --no-install illustrations`,
never without the flag: the name `illustrations` on npm is not ours, and npx
would download and run whatever has it. The same for any other command run
through npx here. `tests/cli.test.ts` checks.

### The project's root

Nothing may find the client's repository from the kit's own location.
Functions take `repoRoot`; only `src/package.ts` looks at where the kit is,
and only for the kit's own files. Products are in `products/<key>/`, or in
the one folder `package.json`'s `illustrata.productsFolder` names
(`src/layout.ts`); never write `"products"` into a path, use
`productDirFor`, `productsFolderOf` or `productPath`. A new setting is off
by default, so a repository that does not set it builds the same release
IDs and passes the same checks.

### The UI toolkit

A client's screens (`@illustrata/client-sdk`) may share the repository.
`check-workflows` accepts that toolkit's two documented reusable workflows
(`UI_WORKFLOWS`) at its installed version's tag. Of their inputs it reads
only that a publish call gets no `DEFINITION_*` variable, so neither toolkit
needs a release when the other's inputs change. Accept no other of its
workflows without reading what it runs.

The kit's own callers may pass `typecheck-command` and `test-command`
(`COMMAND_INPUTS`). Only the uncredentialed jobs read them, through `env`,
never written into a script; the publish job of `publish-release.yml` must
never see them.

### Release channels

`main` publishes `<clientKey>--<productKey>`; `preview/<channel>` publishes
`<clientKey>--<channel>--<productKey>` (`src/channels.ts`,
`docs/PUBLISHING.md`, "Channels").

- A build with no channel must stay the same, byte for byte: channels
  change nothing on `main`. `tests/golden.ts` and `tests/channels.test.ts`
  check.
- The channel comes from `GITHUB_REF` in GitHub Actions and from
  `--channel` elsewhere, never from a workflow input, a variable or the
  current git branch. In `publish-release.yml` the jobs `publish` (`main`)
  and `publish-preview` (`preview/<channel>`) are the same but for their `if`,
  environment and role, each fixed in the file; an input never chooses
  either. The test job's "Release target" step mirrors the UI toolkit's
  target job; nothing is passed between jobs.
- `KNOWN_CHANNELS` follows the portal's list of known channels: the portal
  learns a channel first. The name grammar is the portal's.
- Keep the full `definitionKey` in `contract.json`, so a channel's release
  ID never equals `main`'s (the portal requires release IDs to be unique
  across names).
- No new `release.json` field until the portal accepts it, production
  first. `source` is written only for Dev builds; the planned `mergedFrom`
  is not written at all yet (`src/release.ts` above `MANIFEST_KEYS_1`).

The Dev channel, `dev`, is the exception to one channel per branch: every
other branch publishes `<clientKey>--dev--<productKey>` through
`publish-dev.yml` (`docs/PUBLISHING.md`, "Dev builds").

- It is asked for with `--channel dev`, the one `--channel` allowed in
  GitHub Actions; the branch is still `GITHUB_REF`'s, and locally
  `--branch`. `PREVIEW_CHANNELS` (every known channel but `dev`) is what
  `preview/<channel>` may name.
- The branch rule (`devBranchProblem`), its reason texts and its test table
  are shared word for word with the portal and the UI toolkit. Change them
  together, never here alone.
- A Dev release's branch is in `assets/build-source.json` (hashed; only the
  branch, never a commit, time or run) and in `release.json`'s `source`.
  Plain and `next` builds must never gain either: `tests/golden.ts`
  (`GOLDEN`, `GOLDEN_NEXT`) and `tests/dev.test.ts` check.
- Refs, branch names and commit titles reach a workflow script only
  through `env`, never through `${{ }}` in `run`; the tests check every one
  of the kit's workflows. Scripts of the Dev workflow never print the ref.

### No product or client code

The kit holds nothing specific to a client or product. Samples are made up.

### Public repository

This repository and package are public. Never commit credentials, keys, AWS
account IDs, role ARNs, bucket names, internal host names, Spark tenants,
the names of clients or people, client data, or the names of internal
documents: not in code, docs, fixtures, test names, commit messages or pull
requests.

### Workflows

- Pin every action to a full commit SHA with a `# vX.Y.Z` comment. Write
  YAML in block style. No secrets, no workflow-level permissions.
- `id-token: write` only on the publish jobs (`publish` and
  `publish-preview` of `publish-release.yml`, `publish` of
  `publish-dev.yml`, and the npm one). Each may run exactly the
  lines `tests/workflows.test.ts` lists. Change the list together with the
  job, and read the change as a security change.
- The publish job of `publish-release.yml` builds from its own checkout with
  install scripts off, refuses unless it runs on `main` or a `preview/`
  branch and its commit is that branch's head, and checks everything
  before the step that assumes the role. Never pass anything into
  it from another job, give it a package cache, or run tests in it.
- Client repositories call the workflows at a version's tag, so a workflow
  and the commands it runs always ship together. A tag is as sensitive as
  the credentials of every client's publish job: rulesets protect `v*` and
  `main` (README.md, "First-time set-up").
- What the publish job runs loads no npm package but esbuild, TypeScript and
  tsx. Import anything that needs another one only inside the command that
  uses it (`src/cli.ts`; `tests/cli.test.ts` checks).
- `scripts/install-typst.sh` verifies the archive's SHA-256. Its header says
  how to change the version. The portal's renderer must move with it.

## Checks

```bash
npm ci
npm run ci            # build, typecheck, every test (needs Typst 0.15.1)
npm pack --dry-run    # package contents
```

`tests/pack.test.ts` installs the packed package into a made-up client
repository with npm, so it needs npm's registry or cache. CI runs everything
on the oldest supported Node too (22.14.0), where Node cannot load
TypeScript by itself.

Add a changeset for anything a client repository would notice
(`npm run changeset`). Plain comments and documents. Exact versions for every
dependency.
