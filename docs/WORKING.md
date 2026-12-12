# Everyday work, step by step

Each recipe names the files you touch and the commands you run, in a
client's illustrations repository. The examples use two made-up products:
`fixed-annuity` (one Coherent call, runtime contract 1) and `index-annuity`
(several, runtime contract 2); use your product's key instead. Paths such
as `documents/...` or `fixtures/...` are inside `products/<key>/`, and "the
product's `docs/PAGES.md`" is `products/<key>/docs/PAGES.md`. In a
repository that also holds screens, `products/` is the folder
`package.json`'s `illustrata.productsFolder` names, usually `pdf/`
(`docs/CLIENT_REPO_SETUP.md`). `docs/...` alone is the kit's, this folder
(`node_modules/@illustrata/illustrations-kit/docs/`).

`npx --no-install illustrations` finds the repository from the folder you
are in, or takes it with `--root <folder>`. Leave out the product key to act
on every product (`print` only when there is one).
`npx --no-install illustrations --help` lists every command.

Every change ends the same way:

```bash
npm test
npm run typecheck
npx --no-install illustrations doctor          # set-up, workflows, AGENTS.md
npx --no-install illustrations build-release   # every product, to dist/releases/
```

All four must pass. Then commit, open a pull request, and merge to `main`
once CI passes. What happens next:

1. The release workflow tests, builds every product's release and publishes
   each to the staging bucket (`docs/PUBLISHING.md`). A release whose files
   did not change is found already there, checked, and left as it is.
2. In the staging portal admin, the release appears on the product's page
   after an admin checks the bucket for new releases.
3. Someone connects the release to the product. Nothing changes for a
   product until then.

The approve commands rewrite stored files. Run them only after a change you
meant to make, and read the whole diff (`git diff`) before committing. A
changed number in an approved model is a changed illustration.

## What comes back in the JSON: which file to change

By default a JSON caller gets Coherent's response as Coherent sent it,
plus a small header of ours, `illustrata` (request ID, release, versions,
date, hashes). **No model data is returned by default**: the model
`data.ts` builds is printed, and only the values `response.ts` lists in
`responseData` are returned, under `illustrata.data`. `docs/FORMAT.md`,
"What comes back in the JSON, and where each thing is written", has the
exact format with examples.

| I want to... | Change | What happens |
|---|---|---|
| return Coherent's outputs | nothing | They are passed through as sent, every output Coherent returns |
| return a calculated value in the JSON (an owner's age, a total, a state name), or an adjusted Coherent value | build it in the model (`data.ts`, declaring its derivation or constant in `product.ts`), then list it in `response.ts` (`responseData`) | Returned under `illustrata.data.<name>`; printed too if a page uses it. Never written into Coherent's outputs. Below, "Return a calculated value in the JSON" |
| return a value the model already has (a figure the pages print) | `response.ts` (`responseData`) only | Returned under `illustrata.data.<name>` |
| add a value for the pages only | `data.ts` (and `product.ts` for its source) | Printed; not returned unless listed in `responseData` |
| give Coherent's outputs or columns different names | `response.ts` (`outputNames`) | Renamed in the JSON answer only. The PDF, `data.ts` and the `source` refs keep Coherent's names |
| add page-only content (cover tiles, page rows, footer text) | `data.ts`, under the model's `document` key | Printed, never returned: `responseData` cannot list it |

Neither table in `response.ts` can change a Coherent value: `outputNames`
only renames, and `responseData` only picks values out of our model.

### Return a calculated value in the JSON

Files: `data.ts`, `product.ts`, the model's schema (`modelSchema()` in
`model.ts`), `response.ts`, `version.ts`, the product's `docs/MODEL.md`.

1. Compute it in `data.ts` and put it in the model outside `document`, as
   a `Num` with a `derivation` (or `constant`) source. Skip this and the
   next two steps if the model already holds the value.
2. Declare that derivation or constant in `product.ts`, with its reason.
3. Add the field to the model's schema and to `docs/MODEL.md`, raise
   `modelVersion`, then
   `npx --no-install illustrations approve-fixtures <product>` and read the
   diff. To print the value as well, add it to the document's template, then
   follow "Change wording or layout on a page" below for its label and the
   approved page text.
4. List it in `responseData` in the product's `response.ts`: a name, and
   the path to the value in the model. For example, once steps 1 to 3
   have added an `oldestOwnerAge` Num to the model's `summary`,
   `oldestOwnerAge: "summary.oldestOwnerAge.value"`. A path ending in
   `.value` returns the plain number; without `.value` the whole
   `{ value, display, source }` object is returned. A path may not start
   at `document`.
5. `npx --no-install illustrations build-release <product>`. The build walks
   every path in the model of every saved case and stops when one does not
   resolve, naming the entry, the path and the case: the portal would answer
   500 (`response_data_missing`) for such a request. A value that is missing
   in some cases (a joint owner) needs a path that ends at something every
   model has, `null` included.

   The build only proves the path resolves in the SAVED cases. The main
   risk is an index step into a list whose length depends on the request:
   `parties[2]…` builds when every saved case has a joint annuitant (a
   third party), then a request without one gets a 500
   `response_data_missing`. Likewise a value that is `null` for some
   requests (a `rider` that is null without the rider) cannot be stepped
   through. Prefer a field every model
   always has, or return the whole list (`ledger`) instead of one indexed
   row, and add a saved case for each kind of request before listing a
   value that depends on it.
6. The release ID changes (`contract.json` carries the table). Raise the
   contract version in `version.ts` (minor: callers can ignore an added
   value; major when you remove or change one). Before the product's first
   published release there are no callers, so the version can stay as it is.

A release with `responseData` needs a portal that knows that key; an
older portal refuses the release. To stop returning a value, take it out
of the table (and raise the major version); an empty table writes nothing
into the release.

### Rename outputs in the JSON

Files: `response.ts`, `version.ts`.

1. Add entries to `outputNames` in the product's `response.ts`
   (`docs/FORMAT.md`, "Renaming outputs", has each key form). For a runtime
   contract 2 product the table is grouped by service.
2. `npx --no-install illustrations build-release <product>`. The build
   refuses a key that is not a declared output, a column no saved case has,
   a bad or repeated new name, columns of one output that swap or chain
   names, or a new name that is already an output (one the table does not
   rename) or a column, and says which key and which rule.

   Those last checks look only at the saved cases. The portal returns
   every output Coherent sends and refuses a request whose answer already
   holds a new name, so a product with a rename table must keep Coherent's
   full outputs in its saved cases, untrimmed. The build prints a warning
   when no saved case holds an output beyond the declared ones; if Coherent
   really sends nothing more, the warning can stay, otherwise recapture
   the cases with every output.
3. The release ID changes (`contract.json` carries the table). Raise the
   contract version: callers see new names.

To stop renaming, empty the table again (`{}`). An empty table writes
nothing into the release.

## Change wording or layout on a page

Files: `documents/illustration/main.typ` and
`documents/illustration/lib/*.typ`. Read the product's `docs/PAGES.md`
first.

1. Edit the template. Fixed wording lives in the template; every number
   comes from the model, as a Num's `display`. Never type a number into a
   template.
2. Look at the result:

   ```bash
   npx --no-install illustrations print fixed-annuity sample --png /tmp/pages
   ```

   This writes `dist/print/fixed-annuity/sample.illustration.pdf` and one PNG
   per page in `/tmp/pages`.
3. `npm test` fails on the stored page text (`tests/pages.test.ts`) for
   every case whose text changed. If the layout checks fail instead, text
   runs out of its column or past its space: fix the template.
4. Approve the new page text, then read the diff of
   `fixtures/*.illustration.pages.json`. Only the wording you changed
   should differ.

   ```bash
   npx --no-install illustrations approve-pages fixed-annuity
   ```

The release ID changes, because the pages are in the release. The models do
not change.

## Add or change the PDF design review's inputs

Files: `review.ts`, the product's `docs/PAGES.md` ("Design mode"), and,
for a product new to the review, `data.ts`, the model schema and the
templates. `docs/FORMAT.md`, "`review.json`" and "Design mode", has the
format.

1. In `review.ts`, add the request field to `inputs`: its `section`, a
   `control` (`select`, `number`, `toggle`, `date` or `text`), and only
   what the request schema does not already say (a clearer `label`,
   `help`, `options` with labels, `min`/`max`/`step`, a `unit`). Show it
   only when it matters with `showWhen` (`{ field: "Owner_Type", in:
   ["Joint"] }`). Inputs valid only together go in a `group` with a sum
   rule (the allocation split). A person's four fields come from
   `personInputs` and a select's options from `selectOptions`
   (`@illustrata/illustrations-kit/review-inputs`).
2. If the new input changes which pages or rows print, check design mode
   still branches as a real answer does: if a page decision reads a
   workbook value, keep that column (`keepColumns`) or put the value back
   (`set`), and say why in `review.ts` and `docs/PAGES.md`. A new base
   case goes in `bases` and must be a saved case. If the rows or ages
   follow the request, design mode rebuilds them in `shape`
   (`docs/WORKBENCH.md`, "Structure follows the request").
3. Look at it:

   ```bash
   npx --no-install illustrations print index-annuity glwb --design --png /tmp/pages
   ```

4. `npm test` (each product's `tests/design.test.ts` compares every saved
   case's design render with its real render, element by element) and
   `npx --no-install illustrations build-release`. The release ID changes:
   `review.json` is in the release.

A product new to the review follows the checklist in
`docs/WORKBENCH.md`: design mode in `shape` (`isDesignPreview`, `blank`
and `blankLabel` from the kit, `document.designPreview` in the model and
its schema, and the rows and ages rebuilt from the request), the design
mark in its page shell, the kit's `lib/review.typ`
(`npx --no-install illustrations copy-typst <product>`), element labels, and a
`tests/design.test.ts` that runs `designCaseSuite`.

## Label an element for the design review

Files: `documents/illustration/lib/*.typ`, the product's `docs/PAGES.md`
("Element IDs"). The kit's `docs/PAGES.md` has the convention.

1. Wrap the element in `review-el("<page>.<kind>[.<key>]", ...)`, or, for
   a table row, place a `review-area` in its first cell (`row-area` in the
   values pages). Use `breakable: false` inside a fixed-height region.
2. `npm test`. The stored page text and the layout tests must pass
   unchanged; do not approve new page text for a label. If they fail, the
   label moved something: wrap a block rather than running text, or make
   it not breakable.
3. List the ID in the product's `docs/PAGES.md`.

## The workbook changed what it returns

Files: `fixtures/<case>.json`, `fixtures/context.json`, `cv-outputs.ts`
(and `data.ts` if the model changes), maybe `product.ts`, `request.ts` and
`version.ts`, and the product's
`docs/MODEL.md`.

1. Capture new saved cases from the new workbook version (below, "Add or
   replace a saved case"): `npx --no-install illustrations capture <key>`
   sends every saved case's request again. Keep the same requests, so the
   diff shows only what the workbook changed. Set `fixtures/context.json`
   `preparedOn` to the IssueDate the answers were calculated with.
2. `npm test` shows what no longer fits. `shape` refuses an answer whose
   structure it does not expect; change `cv-outputs.ts` to read the new
   structure. A new or removed output also changes the product's list of
   output names and the declarations in `product.ts`. If the workbook now
   returns a value the release used to supply, remove its constant or
   derivation from `product.ts` and read the output instead.
3. If the model's fields change, update the model's schema (`modelSchema()`
   in `model.ts`) and `data.ts`, the product's `docs/MODEL.md`, the
   templates that print them, and raise the contract version in
   `version.ts` (minor for an addition callers can ignore, major for
   anything else).
4. Approve the models, then the pages:

   ```bash
   npx --no-install illustrations approve-fixtures fixed-annuity
   npx --no-install illustrations approve-pages fixed-annuity
   ```

5. Read the diff of every `fixtures/*.model.json`. Check that each changed
   number has the new workbook answer as its `source`, and that the
   `display` is what the page should print. Then read the page text diff.
6. Record the new workbook version in the product's `README.md`.

## Change a request rule

Files: `request.ts` (the request reader and its JSON Schema), `cv-inputs.ts`
or `rules.ts`, `tests/request.test.ts`, and the product's `README.md` when
the rule makes the release refuse something it used to accept.

1. Change the rule. `prepare` never throws for a bad request: it returns
   every problem, field by field. Keep the request schema in step with the
   reader.
2. If the rule uses a value of its own (a limit, an age), declare it as a
   constant in `product.ts` with its reason and source.
3. Add tests to `tests/request.test.ts` for a request the rule accepts and
   one it refuses. Run them on their own while you work:

   ```bash
   npx --no-install vitest run products/fixed-annuity/tests/request.test.ts
   ```

4. If any saved case's model changes, `npm test` says so. Approve with
   `npx --no-install illustrations approve-fixtures fixed-annuity` and read
   the diff.
5. A change callers see raises the contract version in `version.ts`.

## Add or replace a saved case

Files: `fixtures/<case>.json`, then the approved files the commands write.

### With the capture command

`npx --no-install illustrations capture` sends the workbook inputs to the
Illustrata portal, which calls Coherent and returns the raw outputs
(`src/capture.ts`). You need no Coherent key. It needs, once, some local
settings, never committed: put them in a `.env` file at the repository root,
which git ignores (or set them in the terminal, which wins over `.env`):

```
ILLUSTRATA_API_URL=<the portal's API address, for example https://api.example.com>
ILLUSTRATA_API_KEY=<an Illustrata API key linked to the products>
ILLUSTRATA_PRODUCT_FIXED_ANNUITY=<the fixed-annuity product's slug in the portal>
ILLUSTRATA_PRODUCT_INDEX_ANNUITY=<the index-annuity product's slug in the portal>
```

`ILLUSTRATA_PRODUCT_<PRODUCT>` is the product key in capitals with `_` for
`-`. Use the staging portal and its test products. Which workbook the portal
calls:

- **A release is connected to the product:** the workbook address and version
  on its Illustration engine card. To capture from a newer workbook version,
  change it there first.
- **No release yet (a new product):** create the product in the portal with
  its Coherent connection and the workbook's execute URL as its endpoint, and
  link the API key to it. A runtime contract 2 product with several services
  needs one such portal product per service until its first release is
  connected, named with `ILLUSTRATA_PRODUCT_<PRODUCT>_<SERVICE>`. Remove those
  lines afterwards.

Every call is in the portal's request log.

Then:

```bash
npx --no-install illustrations capture fixed-annuity                    # every saved case again
npx --no-install illustrations capture fixed-annuity --case trust,5yr   # some of them
npx --no-install illustrations capture index-annuity --new <folder>     # each <case>.request.json there, as a new case
```

For each case it runs the product's own `prepare` (with
`fixtures/context.json`'s `preparedOn`), sends the inputs to the portal (once per
run for contract 2), and writes `fixtures/<case>.json` with the request, the
inputs sent (contract 2), Coherent's outputs unchanged and the response's
version fields. It writes nothing if any case fails. Then it approves the
models and the page text, as the two approve commands below do. Read the
whole diff before committing: a changed number is a changed illustration.
Add a new case to the table in `fixtures/README.md` (step 5 below).

### By hand

Cases can also be captured by hand:

1. Send the request to the product on the portal's staging environment.
   Use made-up people only, never real client data.
2. Open the call in the staging portal's request log. Copy the request
   body, Coherent's `response_data.outputs`, and from `response_meta` the
   fields `version`, `version_id` and `compiler_version`. Copy every
   output, untrimmed, also the ones the product does not declare: the
   rename check for `response.ts` relies on them (above, "Rename outputs
   in the JSON").
3. Save them as `fixtures/<case>.json`:

   ```json
   { "request": { ... }, "outputs": { ... }, "responseMeta": { "version": "...", "version_id": "...", "compiler_version": "..." } }
   ```

   A runtime contract 2 product (several calls per request, see
   `docs/FORMAT.md`) has one answer per run instead, from each run's call
   in the request log: the inputs sent to Coherent for that call, its
   outputs and its response metadata, and exactly these keys:

   ```json
   { "request": { ... }, "answers": { "current": { "inputs": { ... }, "outputs": { ... }, "responseMeta": { ... } }, "guaranteed": { ... } } }
   ```

   The build checks each run's `inputs` against what `prepare` returns for
   the request, so an answer saved under the wrong run, or from another
   request, fails.

   Case names are lower-case words joined by hyphens. Keep every number as
   captured; never edit or round it.
4. Write its approved model and page text, and read both:

   ```bash
   npx --no-install illustrations approve-fixtures fixed-annuity
   npx --no-install illustrations approve-pages fixed-annuity
   ```

5. Add the case to the table in `fixtures/README.md`.

Every saved case goes into the release, so the release ID changes.

## Print locally

Typst 0.15.1 must be on `PATH` as `typst`, or named by the `TYPST`
environment variable.

```bash
npx --no-install illustrations print fixed-annuity sample                        # dist/print/fixed-annuity/sample.illustration.pdf
npx --no-install illustrations print fixed-annuity sample --out /tmp/sample.pdf  # another file
npx --no-install illustrations print fixed-annuity sample --png /tmp/pages       # plus one PNG per page
npx --no-install illustrations print fixed-annuity sample --design               # the case in design mode
```

The kit passes the model to Typst as the input `data`, one command-line
argument, as the portal's renderer does. Linux allows at most 128 KiB in
one argument, so a model whose argument is over 64 KiB (`src/print.ts`,
`MODEL_ARGUMENT_LIMIT`) is printed from a file instead: the kit copies the
document folder to a temporary folder, writes the model there as
`kit-model.json` and passes `--input model-file=/kit-model.json`. A
document opts in by reading the model this way in its entry:

```typst
#let model-file = sys.inputs.at("model-file", default: none)
#let m = if model-file != none { json(model-file) } else { json(bytes(sys.inputs.at("data"))) }
```

The renderer always passes `data` and no other file, so there the second
branch runs. A larger model for a document that does not opt in fails with
a message saying so.

The print uses the case's approved model (`fixtures/<case>.model.json`), so
approve a changed model before printing it. With more than one product,
`print` needs the product key.

## When a check fails

- **`npm test`.** The failing test's file says what broke:
  `products/<key>/tests/cases.test.ts`, a saved case's model or its checks;
  `pages.test.ts` or `stress.test.ts`, the printed pages or their layout;
  `request.test.ts`, the request rules; `design.test.ts`, design mode. A
  model or page text that differs from the approved file after a
  change you meant is fixed by approving it; any other failure is a real
  problem to fix.
- **`npm run typecheck`.** A TypeScript type error; the message names the
  file and line.
- **`npx --no-install illustrations doctor`.** Each line under "Missing"
  says what to fix. Workflow rules are in `docs/PUBLISHING.md` ("Checks on
  the workflows"; `npx --no-install illustrations check-workflows` runs them
  alone). "Not the one of kit ..." or another tag:
  `npx --no-install illustrations sync`.
- **`npx --no-install illustrations build-release`.** The build refuses a
  release that breaks the rules in `docs/FORMAT.md`. The usual messages:
  - "the bundled logic's model differs from fixtures/<case>.model.json":
    the code changed a model; run `npm test` and approve if you meant it;
  - "fixtures/<case>.model.json is missing": approve the new case;
  - "logic.mjs breaks the mapping rules": the mapping code reads the clock,
    imports something or uses something else `AGENTS.md` forbids;
  - "mapping code may import only ..." or "reaches files that may not go
    into logic.mjs": `logic.ts` or a file it imports uses another part of
    the kit, an npm package or a file outside the repository;
  - "sourceRepository is ..., but this is ...": `package.json` names another
    repository than the one on GitHub;
  - "has a carriage return": the file has Windows line endings; save it
    with LF;
  - "response.ts breaks the rename rules": a line follows for each key
    that breaks a rule in `docs/FORMAT.md`, "Renaming outputs";
  - "response.ts breaks the responseData rules": a line follows for each
    entry whose name or path breaks a rule, or whose path does not resolve
    in a saved case's model (it names the case and where the walk
    stopped); `docs/FORMAT.md`, "Returning model values";
  - "response.ts is build-time data": `logic.ts` or a file it imports
    imports `response.ts`. Remove the import; a calculated value belongs in
    `data.ts`, and is returned by listing it in `responseData`;
  - "a model's top-level document key ... must be an object": `shape` put
    something other than an object under `document`;
  - "review.ts breaks the review rules": a line follows for each problem
    (a field not in the request schema, an unknown section or group, a
    case that is not a saved case, a malformed condition);
  - "review.ts is build-time data for the PDF design review": `logic.ts`
    or a file it imports imports `review.ts`;
  - "Design mode, case <case>: ...": the case's design-mode model fails,
    from a placeholder rule that does not apply, `shape` refusing the
    blanked answer, a model check, or a missing `document.designPreview`;
  - "Design mode does not print": a design-mode print failed, printed no
    blank or no design mark, or used an element ID twice
    (`docs/PAGES.md`).
- **CI on the pull request** runs all four commands, then checks the built
  releases as the publisher would. **The release run on `main`** is
  covered in `docs/PUBLISHING.md`, "When a publish fails".

To check a built release folder again later:

```bash
npx --no-install illustrations verify-release dist/releases/<definitionKey>/<releaseId>
```

## Add a product

1. Decide how many Coherent calls one request makes. One: runtime
   contract 1. Several (the same workbook for two scenarios, say): runtime
   contract 2, with services and runs (`docs/FORMAT.md`, "Runtime contract
   2").
2. Create `products/<productKey>/` with `version.ts` (client key, product
   key, contract version), `request.ts` (request types, `readRequest`,
   `requestSchema()`), `model.ts` (`modelSchema()`, the model's JSON
   Schema; not mapping code), `cv-inputs.ts` (the workbook inputs for a
   request), `cv-outputs.ts` (reading and checking the answer), `data.ts`
   (`shape` and the model's types), `rules.ts` (product rules `prepare`
   and `shape` share), `references.ts`, `logic.ts` (`prepare`, and the
   default export the kit bundles, with `runtimeContract` 1 or 2) and
   `product.ts` (the default export
   declaring operations, documents, constants and derivations; for
   contract 1 the workbook inputs and outputs per operation, for contract
   2 `runtimeContract: 2`, the services and each operation's runs). The
   kit finds a product by its `product.ts`. Add `response.ts` with both
   tables empty (`docs/FORMAT.md`, "`response.ts`"): no renames and no
   model data in the JSON answer. "A product's files" below says what goes
   in each.
3. Capture saved cases into `fixtures/<case>.json` (contract 1
   `{ request, outputs, responseMeta }`, contract 2
   `{ request, answers }`), with `fixtures/context.json` (above, "Add or
   replace a saved case").
4. Write tests under `products/<productKey>/tests/` that run every case and
   check its model (`loadCase` and `runCase`, or for contract 2 `loadCase2`
   and `runCase2`, from `@illustrata/illustrations-kit/testing`).
5. `npx --no-install illustrations approve-fixtures <productKey>`, and
   review the models.
6. `npx --no-install illustrations build-release <productKey>`.
7. Describe the model in `products/<productKey>/docs/` before anyone writes
   its pages, and give the product a `README.md`.

The client key must be the portal's key for the client: the portal decides
which client owns a release from it. It must also be one the publishing
role allows (`docs/PUBLISHING.md`), and the one every other product in the
repository has.

Choose a product key equal to the portal product's slug: the PDF
workbench finds a product's releases by it (`docs/WORKBENCH.md`, "Which
releases the portal lists").

The release workflow builds every product into one folder and publishes
each release in it (`docs/PUBLISHING.md`), so a second product needs no
change to the workflow.

### A product's files

"cv" is contract values.

| File | Its job |
|---|---|
| `request.ts` | The request: what a caller may send and its checks (`readRequest`), with the request's JSON Schema (`requestSchema()`) |
| `cv-inputs.ts` | The cv inputs: what is sent to the contract values calc (and any other service) for a request. `prepare` in `logic.ts` calls it |
| `cv-outputs.ts` | The cv outputs: the calc's answer read and checked. The file that changes when the workbook's outputs change |
| `data.ts` | The data: the model the pages print, built from the request and the cv outputs. Exports `shape`. Not returned to a JSON caller, except the values `response.ts` lists in `responseData` |
| `response.ts` | The JSON answer's two optional tables: `outputNames` (other names for Coherent's outputs; renames only) and `responseData` (the model values returned under `illustrata.data`, by path). Both empty by default. Never changes a Coherent value. Not part of `logic.mjs` |
| `review.ts` | Optional, the PDF design review: the inputs the review tool shows, the saved case each request starts from and the placeholder rules of design mode. Written into the release as `review.json`; not part of `logic.mjs` |
| `references.ts` | The values the release supplies itself (each declared in `product.ts`) |
| `rules.ts` | Product rules shared by the files above (each declared in `product.ts`) |
| `product.ts` | What the release declares: keys, operations or services and runs, documents, constants and derivations |
| `logic.ts` | The entry bundled into `logic.mjs`: `prepare` (written here) and `shape` (from `data.ts`) for each operation |
| `version.ts` | Client key, product key, contract version |
| `model.ts` | The model's JSON Schema (`modelSchema()`), for `contract.json`. Not mapping code: `product.ts` imports it, `logic.ts` does not reach it. The model's types are in `data.ts` |
| `printable.ts` | Optional and generated: the characters the pages' fonts print, for a product whose request checks them |
| `documents/`, `fixtures/`, `tests/`, `tools/`, `docs/` | Pages, saved cases, tests, tools and the product's documents |

The kit reads only `product.ts`, `logic.ts`, `response.ts`, `review.ts`,
`documents/` and `fixtures/` by name. The rest is the convention every
repository follows, so that people and agents find things where they
expect them.

### What to import from the kit

| In | Import |
|---|---|
| mapping code (`logic.ts` and what it imports) | `.../num` and `.../design`, and types from `.../types`. The build refuses anything else |
| `product.ts`, `response.ts` | types from `.../types` |
| `review.ts` | the type `Review` from `.../review`, helpers from `.../review-inputs` |
| `tests/`, `tools/` | `.../testing` (saved cases, the build, printing, `findProjectRoot`), `.../placeholders`; `.../testing/design` for `designCaseSuite` |
| `vitest.config.ts` | `.../vitest` |

(`...` is `@illustrata/illustrations-kit`.)

## Upgrade the kit

```bash
npx --no-install illustrations build-release --skip-design-print   # note the release IDs
npx --no-install illustrations upgrade <version>
npm test && npm run typecheck && npx --no-install illustrations doctor && npx --no-install illustrations build-release
```

`upgrade` installs exactly that version and updates the two workflow tags
and the shared section of `AGENTS.md` with it; commit them together with
`package-lock.json`. Read the kit's `CHANGELOG.md` for every version you
pass. Release IDs stay the same unless it says otherwise: a changed ID that
the changelog does not explain is a problem to report, not to publish. If
`lib/review.typ` changed, `npx --no-install illustrations copy-typst`
updates each product's copy (and its release ID).
