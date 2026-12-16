## Illustrations rules (shared by every client's illustrations repository)

This section is maintained in `@illustrata/illustrations-kit`
(`docs/AGENTS_SHARED.md`) and copied here by
`npx --no-install illustrations sync`. Do not edit it in this repository: CI
fails when it is not the installed kit's. Keep facts about this client and
its products outside it.

### What this repository is

One client's illustration products. Each `products/<key>/` is built into a
release: the request a caller may send, the mapping to and from the
Coherent workbook, the pages (Typst) and the saved cases. Merging to `main`
publishes releases to Illustrata's staging bucket. An Illustrata admin then
registers a release in the portal and connects it to a product.

| This repository owns | The kit owns | The Illustrata portal owns |
| --- | --- | --- |
| The products: request rules, mapping code, pages, saved cases, their tests and docs | The release format, the build and its checks, printing, publishing, CI and release workflows, this section | Clients, products, Coherent addresses and keys, running releases, rendering PDFs, registering and connecting releases |

A task that needs something from the other two columns is not done here.
Never copy kit code into this repository, patch `node_modules`, or work
round a check. Say what is needed in the pull request and stop there.

### Running the kit

Run `npm ci` first, and always write `npx --no-install illustrations ...`.
Without `--no-install`, in a clone where the kit is not installed, npx
downloads and runs whatever package is called `illustrations` on npm. That
is not this kit and could be anyone's code, and without a terminal npx does
not ask. If the command is refused, run `npm ci`; never drop the flag.

### Where things go

| Path | What |
| --- | --- |
| `products/<key>/` | Everything about one product, and nothing about another |
| `products/<key>/product.ts` | What the release declares: keys, workbook inputs and outputs (or services and runs), documents, constants, derivations |
| `products/<key>/logic.ts` | The entry of the mapping code: `prepare` and `shape` |
| `request.ts`, `cv-inputs.ts`, `cv-outputs.ts`, `data.ts`, `rules.ts`, `references.ts`, `model.ts`, `version.ts` | In each product: the request, the workbook inputs, the workbook answer, the model (`shape`), shared rules, supplied values, the model's JSON Schema, the keys and contract version |
| `response.ts`, `review.ts` | Build-time data: the JSON answer's two tables, and the PDF design review |
| `documents/<name>/` | The pages: Typst sources, fonts, images |
| `fixtures/` | Saved cases, approved models and page text |
| `tests/`, `tools/`, `docs/`, `README.md` | The product's own |
| `package.json` `illustrata.sourceRepository` | This repository's `<owner>/<name>` on GitHub, letter case included. A release published with a wrong one cannot be corrected |
| `package.json` `illustrata.productsFolder`, `contractsFolder`, `importFence` | In a repository that also holds screens: the products are in `pdf/<key>/` instead of `products/<key>/` (read `products/` as that folder throughout); a product imports only from its own folder, `contracts/`, the kit, Node's modules and listed packages installed in `node_modules`, never `react`, `react-dom` or `@illustrata/client-sdk`; `contracts/` imports only `contracts/` (no packages, no Node modules). Never change these in an existing repository without being asked: renaming the folder changes every release ID |

`dist/`, approved models, page text, `lib/review.typ` and `printable.ts` are
written by commands, never by hand. Do not commit `dist/`.

Every product has the same client key: the portal's key for the client.

### Where to read more

The kit's documents are in `node_modules/@illustrata/illustrations-kit/docs/`:

| Read | Before |
| --- | --- |
| `WORKING.md` | any everyday job: each has its steps, files and commands |
| `FORMAT.md` | changing `product.ts`, `response.ts`, `review.ts` or the model |
| `PAGES.md` | labelling page elements |
| `WORKBENCH.md` | changing `review.ts` or design mode |
| `PUBLISHING.md` | touching `.github/`, or when a release run fails |
| `CLIENT_REPO_SETUP.md` | setting the repository up |

Read the product's `README.md` and `docs/` before changing the product.

### Mapping code

The mapping code is `logic.ts` and everything it imports. It runs in the
portal's locked-down runtime. It must:

- import only this repository's files, and from the kit only
  `@illustrata/illustrations-kit/num` and `/design` (and types from
  `/types`). No other npm package. The build refuses the rest;
- not read the clock (the date of a call is `context.preparedOn`), the
  network, files, `process`, environment variables, randomness or `Intl`;
- give the same result for the same request, outputs and context, always;
- never throw from `prepare` for a bad request: return every problem, field
  by field;
- throw from `shape` when the workbook's answer cannot be used, rather than
  guess a value;
- for runtime contract 2 (several Coherent calls), return from `prepare`
  exactly the declared runs, each with only its service's declared inputs,
  and name the run in every output source (`current:Ledger[7].Cash Value`).

The build scans for these, as a guard for honest authors. Passing the scan
does not make code acceptable; follow the rules.

### Numbers

- Every number in a model is a `Num`: value, display and source. Build it
  with the product's `numBuilders`, which accept only declared names.
- A source is a workbook output, a request field, a constant or a
  derivation. A value or rule the code supplies itself is declared in
  `product.ts` with its reason: a workbook cell, a dated decision or a
  document. When the workbook starts returning it, remove the declaration
  and read the output.
- Round once, in `shape`, through the kit's formats. Keep `value` as it
  came.
- Pages print `display`. A template never types, formats or computes a
  number, and never compares a value to choose wording: the mapping supplies
  a boolean.

### The JSON answer

By default a JSON caller gets Coherent's response as sent plus a small
`illustrata` header, and no model data.

| Need | Where |
| --- | --- |
| Coherent's outputs | Nothing to write |
| A calculated, prepared or adjusted value | Build it in the model (`data.ts`, declared in `product.ts`), then list it in `response.ts` `responseData` with a path; returned as `illustrata.data.<name>` |
| Other names for Coherent's outputs | `response.ts` `outputNames`; renames only |
| Values or text for the pages only | `data.ts`; page-only content under the model's `document` key, which is never returned |

- Never change a Coherent value. Put our value in the model beside it.
- Every `responseData` path must resolve in every saved case, and that
  proves it only for those requests. Do not step into a list by index or
  through a value that is null for some requests; return the whole list, or
  add a saved case for each kind of request.
- Keep both tables empty unless the client needs them. Changing an entry
  changes what callers receive: raise the contract version in `version.ts`.
- `response.ts` and `review.ts` are read at build time. Mapping code must
  not import them.

### Saved cases and test data

- Made-up people and cases only: never real client data, customer or agent
  names, or policy numbers. Use ordinary sample names, and never name a
  case, person or record after an AI or an assistant.
- The PDF workbench shows a saved case's numbers when a reviewer turns on
  "Show sample values" (`sampleValues` in `review.ts`). Capture saved cases
  with realistic inputs (a typical premium, age and allocation), so the
  numbers reviewers see look like a real illustration.
- Saved cases are captured from Coherent's test environment and kept as
  captured, every output included
  (`npx --no-install illustrations capture`). Never edit or round a captured
  number.
- Approve only after a deliberate change
  (`npx --no-install illustrations approve-fixtures <product>`,
  `approve-pages <product>`), and read the whole diff. A changed number in an approved model is a changed
  illustration. Never approve, or edit expected values, to make a test pass.

### Pages and design mode

- Read the product's `docs/PAGES.md` before changing a template. No Typst
  packages and no `datetime.today()`, not even in a comment.
- Text from a request must not run out of its column or page; keep the
  layout tests that prove it.
- Element labels (`review-el`, `review-area`) are always applied, change no
  layout, and have stable, meaningful IDs, unique in a render. List them in
  the product's `docs/PAGES.md`.
- Design mode (`isDesignPreview`) blanks every figure from the workbook and
  every text built from one, sets `document.designPreview`, and keeps the
  real answer's pages and rows. Never change what `shape` returns for a real
  answer to make design mode work.
- When a design render differs from the real one, fix it with a placeholder
  rule, a base case, or by rebuilding the structure from the request in
  design mode (`designLedgerRows`, a declared derivation). Never by editing
  the test. Every product with `review.ts` has `tests/design.test.ts`
  running `designCaseSuite`.

### Publishing

- The two workflows are thin callers of the kit's, at the installed kit's
  tag. Do not add steps, permissions, secrets or inputs to them;
  `npx --no-install illustrations check-workflows` refuses any change of form.
- Publishing activates nothing. Nobody publishes from a laptop.
- `main` publishes `<clientKey>--<productKey>`. A repository with release
  channels also publishes `preview/next` as `<clientKey>--next--<productKey>`,
  for the staging Next set-up only; production refuses those names. Work
  reaches production only by merging its own branch to `main`: never merge
  a preview branch into `main` or into a feature branch.
- With Dev builds (`pdf-dev.yml`), every push to any other branch publishes
  every product as `<clientKey>--dev--<productKey>` for that branch; in the
  staging portal the client's Dev tool switches to it ("Switch to
  branch…"). Branch names and commit titles show in the portal: never put a
  client person's name or data in them. Merge to `main` only when the work
  is approved.
- Text files are LF. The same commit must give the same release ID on every
  machine.

### Before opening a pull request

```bash
npm test
npm run typecheck
npx --no-install illustrations doctor
npx --no-install illustrations build-release
```

- Say which products' release IDs change and why. A change meant to leave
  behaviour alone (moving files, docs, tests, tooling, a kit upgrade) must
  leave every release ID the same: build before and after, and compare.
- Update the product's `README.md` and `docs/` in the same pull request.
- Say what is needed from the kit or the portal, or that nothing is.
- Plain comments and documents. Pin dependencies to exact versions.

### Secrets

Never commit credentials, API keys, Coherent tenants or addresses, AWS
account IDs, bucket names or role ARNs. Local settings for `capture` (the
Illustrata API address and key, and product slugs) go in `.env`, which git
ignores. The workflows use repository variables and no secrets.

### Updating the kit

```bash
npx --no-install illustrations upgrade <version>
```

It installs exactly that version and updates the workflow tags and this
section. Read the kit's `CHANGELOG.md`, then compare release IDs as above
(`WORKING.md`, "Upgrade the kit").
