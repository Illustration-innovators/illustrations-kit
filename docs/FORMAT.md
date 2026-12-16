# Release format

A release is what the Illustrata portal registers and runs for one product:
its request contract, its mapping code and its pages. This file describes
the format that this version of the kit builds. The portal checks every
release against its own rules and refuses one that breaks them; where the
portal and this file differ, the portal is right and this file is wrong.

Paths such as `products/<key>/` are in the client's repository (`pdf/<key>/`
in one that sets `illustrata.productsFolder`; the folder's name is written
into `logic.mjs`, so it is part of the release ID). `src/...`
and `tests/...` are in the kit's own repository, for those changing the kit;
`docs/...` is this folder, `node_modules/@illustrata/illustrations-kit/docs/`.
The examples use two made-up products: `fixed-annuity` (one Coherent call,
runtime contract 1) and `index-annuity` (several, runtime contract 2), of a
client whose key is `acme`.

## Names

- **Client key**: the portal's key for the client that owns the product,
  lower-case words joined by hyphens: `acme`. Every product of a client
  repository has the same one.
- **Product key**: the product within the client: `fixed-annuity`.
- **Definition key**: `<clientKey>--<productKey>`. It never changes for a
  product.
- **Release ID**: the SHA-256 of the release's file list (below). The same
  files always give the same ID. Everything in `release.json` other than
  `sourceRepository`, `sourceCommit`, `build` and `source` is also in a listed file
  (`contract.json` repeats `documents`, `constants` and `derivations`), so
  changing any of it changes the ID.
- **Release number** (v1, v2): given by the portal when it registers a
  release. Not part of the release.
- **Contract version**: `"<major>.<minor>"`, the version of what a caller
  sends and gets back: the request, and in the JSON answer Coherent's
  outputs, the names they are returned under (`response.ts`,
  `outputNames`) and the model values listed for `illustrata.data`
  (`response.ts`, `responseData`). Raise the minor number for an addition
  callers can ignore (a new entry in `responseData`), the major number for
  anything else (a removed or renamed entry, a path that now returns a
  different shape) (`version.ts`). A change to a part of the model that
  `responseData` does not list does not change what a JSON caller sees,
  but it still changes the printed pages and the release ID.
- **Operation**: what a caller asks for. A product has one,
  `illustrate`.
- **Runtime contract**: how many Coherent calls one request makes, and so
  the shape of `logic.mjs` and `release.json`. A product says which in
  `product.ts` (`runtimeContract`); left out, it is 1. Nothing is inferred
  from folder names.
  - **1**: one call per request. The operation names one workbook's inputs
    and outputs.
  - **2**: several calls per request, made at the same time, none needing
    another's answer. Below, "Runtime contract 2".

## What comes back in the JSON, and where each thing is written

A caller who asks the portal for JSON (`?format=json`, or `?format=both`
for the JSON and the PDF) gets Coherent's response as Coherent sent it, in
the same shape as a Legacy product, plus one small section of ours,
`illustrata`. **By default that section is a header only (request ID,
release, versions, date, hashes) and holds no model data.** A product
returns a value of its own only by building it in the model and listing it
in `response.ts` (`responseData`). The portal builds the answer; a product
writes only the files in the last column.

| What the caller gets | Where in the answer | Where you write it |
|---|---|---|
| Coherent's outputs | `response_data.outputs` (contract 1); `runs.<run>.response_data.outputs` (contract 2) | Nothing to write: passed through as sent |
| Other names for Coherent's outputs or columns | the same place, renamed | `response.ts` (`outputNames`), optional |
| A value calculated or prepared in code (an owner's age, a state name), or an adjusted Coherent value | `illustrata.data.<name>`, only when listed | Build it in the model (`data.ts`, `shape`, which also holds the model's types; its JSON Schema is `modelSchema()` in `model.ts`), declare its constant or derivation in `product.ts`, then list it in `response.ts` (`responseData`) with a name and a path into the model |
| The rest of the model (every figure the pages print) | not returned | `data.ts`; returned only if listed in `responseData` |
| Page-only content (cover tiles, page rows, footer text) | never returned | `data.ts`, under the model's top-level `document` key; `responseData` may not list it |
| Coherent's `warnings`, `errors` and `error` | `response_data.warnings`, `response_data.errors` and the top-level `error` (per run under `runs.<run>` for contract 2), each only when Coherent sent that key, as sent after Legacy's cleaning, so often `null` | Nothing to write |

- Coherent's section is never changed in value. A value of ours never goes
  into it; when listed, it goes into `illustrata.data`, beside Coherent's
  outputs. Neither table in `response.ts` can change a Coherent value.
- With `responseData` empty (or left out) the answer has no
  `illustrata.data` key at all. With entries, `illustrata.data` holds one
  key per entry, each the value at its path in the model, exactly as the
  model holds it. A path ending in `.value` returns the plain number of a
  `Num`; without `.value` the whole `{ value, display, source }` object is
  returned.
- The PDF is printed from the whole model, `document` included, whatever
  `responseData` lists. `hashes.model` is the hash of the whole model.
- `outputNames` renames only: it cannot leave an output out, add one or
  change a value. Without it, or with an empty table, the names are
  Coherent's.
- Every `Num` returned in `illustrata.data` keeps its `source.ref` in
  Coherent's own names, also when `outputNames` renames them, so
  `current:Ledger[7].CV` points at
  `runs.current.response_data.outputs.Ledger[7].CV` as Coherent sent it.
- `illustrata.outputs` says `"as-sent"` or `"renamed"`.

One Coherent call (runtime contract 1):

```json
{
  "status": "Success",
  "response_data": {
    "outputs": { "GuaranteedRate": 0.0585, "Ledger": [], "MVAGraph": [] },
    "warnings": null,
    "errors": null
  },
  "response_meta": { "call_id": "..." },
  "error": null,
  "illustrata": {
    "requestId": "...",
    "definition": { "key": "acme--fixed-annuity", "releaseId": "...", "releaseNumber": 3, "operation": "illustrate", "contractVersion": "6.0" },
    "versions": { "workbook": {}, "coherentEngine": "...", "runtime": "2", "renderer": "1" },
    "preparedOn": "2026-11-20",
    "hashes": { "request": "...", "model": "...", "pdf": null },
    "outputs": "as-sent"
  }
}
```

Several Coherent calls (runtime contract 2): one Legacy-shaped answer per
run, under the run's name. This example has three runs, two of one
contract values service and one of a separate rates service.

```json
{
  "status": "Success",
  "runs": {
    "current": { "status": "Success", "response_data": { "outputs": { "Ledger": [] }, "warnings": null, "errors": null }, "response_meta": { "call_id": "..." }, "error": null },
    "guaranteed": { "status": "Success", "response_data": { "outputs": { "Ledger": [] } }, "response_meta": { "call_id": "..." } },
    "rates": { "status": "Success", "response_data": { "outputs": { "CapParRateSelection": [] } }, "response_meta": { "call_id": "..." } }
  },
  "illustrata": {
    "requestId": "...",
    "definition": { "key": "acme--index-annuity", "releaseId": "...", "releaseNumber": 1, "operation": "illustrate", "contractVersion": "1.0" },
    "versions": { "services": {}, "runtime": "2", "renderer": "1" },
    "runOrder": ["current", "guaranteed", "rates"],
    "preparedOn": "2026-11-20",
    "hashes": { "request": "...", "model": "...", "pdf": null },
    "outputs": "as-sent"
  }
}
```

With `responseData` listing values (below, "Returning model values"), the
`illustrata` section also has `data`, for example
`"data": { "issueAge": 60, "guaranteedRate": { "value": 0.052, "display": "5.20%", "source": { "kind": "output", "ref": "GuaranteedRate" } } }`
for
`{ issueAge: "summary.issueAge.value", guaranteedRate: "summary.guaranteedRate" }`.

`response_data.warnings`, `response_data.errors` and `error` (top level for
contract 1, in each run for contract 2) are there only when Coherent sent
them, and hold what Coherent sent after Legacy's cleaning, so they are
often `null`; in the second example the `guaranteed` and `rates` answers
show Coherent sending none of them. `outputs` holds every output Coherent
sent, declared or not.

With `?format=both` the answer also has `pdf`
(`{ "fileName", "data", "pageCount" }`, as a Legacy product). The answer's
shape is chosen by the release's `schemaVersion`, never by the number of
runs.

### `response.ts`

A product may have `products/<key>/response.ts`, exporting `outputNames`
(below, "Renaming outputs"), `responseData` (below, "Returning model
values"), or both, and nothing else: the build refuses any other export, a
default export included, and a file that exports neither (a type-only
import is fine). A table left out means `{}`. A product usually carries the
file with both tables empty.

Both tables are data read at build time. The build refuses a `logic.mjs`
that reaches `response.ts`, so neither can feed a value into the model.
Adding, removing or changing an entry in either changes the release ID and
what callers receive: raise the contract version in `version.ts`.

### Renaming outputs: `outputNames`

- Runtime contract 1: `Record<string, string>`
  (`OutputNames` in the kit's `types` entry).
- Runtime contract 2: `Record<serviceName, Record<string, string>>`
  (`OutputNames2`), one table per service. A service's names apply to every
  run of it. Services with nothing to rename are left out.
- A key is `<Output>`, a declared output of that workbook, or
  `<Output>.<Column>`, a column in every row of that table output.
  `<Column>` is everything after the first dot and is not empty. A column
  key always uses Coherent's output name, also when the same table renames
  that output.
- A new name matches `^[A-Za-z][A-Za-z0-9_]{0,63}$` and differs from the
  name it replaces.
- New output names are unique, and may not equal a declared output that
  is not itself renamed (so two outputs may swap names). New column names
  are unique within one output, and may not equal a column the same table
  renames in that output: `{ "Ledger.a": "b", "Ledger.b": "a" }` (a swap)
  and `{ "Ledger.a": "b", "Ledger.b": "c" }` (a chain) are refused, because
  the portal refuses a row that already has the new name. The same column
  name may be used again in another output.
- A table is a plain object. Never use `__proto__` as a key. An object
  literal whose `__proto__` key has an object value sets its prototype
  instead of naming an output, and would read as an empty table; the build
  refuses it. With a text value (`{ __proto__: "x" }`) JavaScript ignores
  the line entirely, so it is silently dropped and the build cannot see
  it.
- An empty table (`{}`) means no renames and writes nothing: the release
  is byte for byte the one built without the file. A table written has 1
  to 200 entries.

The portal returns every output Coherent sent, and refuses the request
(500) when a new output name is an output in Coherent's answer that the
table does not itself rename, or a new column name is already a key in a
row. So the build also checks a table against the saved cases, which are
what the kit has of Coherent's real answers:

- a renamed column is in the rows of that output in at least one saved
  case;
- a new column name is not another column the saved cases show for that
  output;
- a new output name is not another output the saved cases show, declared
  or not, unless the table renames that output too.
- These checks see only what the saved cases hold. A product with a rename
  table must keep Coherent's full outputs in its saved cases, untrimmed:
  an undeclared output removed from them is one the build can no longer
  check a new name against. The build prints a warning (not a failure)
  when a product has a non-empty table and no saved case holds an output
  beyond the declared ones for that workbook.

```ts
// products/<key>/response.ts, contract 1
export const outputNames: OutputNames = { Ledger: "ledger", "Ledger.Cash Surrender Value": "cashSurrenderValue" };
// contract 2
export const outputNames: OutputNames2 = { contractValues: { "Ledger.CSV": "cashSurrenderValue" }, rates: { CapParRateSelection: "accountRates" } };
```

A non-empty table is written as `outputNames` next to `workbook`, keys
sorted, in `release.json` and `contract.json`: on each operation for
schemaVersion 1, on the service for schemaVersion 2.

```json
"operations": { "illustrate": { "workbook": { "inputs": [], "outputs": ["Ledger", "MVAGraph", "GuaranteedRate"] }, "outputNames": { "Ledger": "ledger", "Ledger.Cash Surrender Value": "cashSurrenderValue" } } }
"services": { "contractValues": { "label": "Contract values", "workbook": { "inputs": [], "outputs": ["Ledger", "Reg1", "101010", "MVA"] }, "outputNames": { "Ledger.CSV": "cashSurrenderValue" } } }
```

`src/output-names.ts` holds these checks.

### Returning model values: `responseData`

Nothing from the model is returned by default. To return a value, build it
in the model (`data.ts`), then list it in `responseData`:
`Record<string, string>` (`ResponseData` in the kit's `types` entry), a name in
`illustrata.data` to a path into the model. The same for runtime
contracts 1 and 2: a request builds one model, whatever its runs.

```ts
// products/<key>/response.ts
export const responseData: ResponseData = {
  issueAge: "summary.issueAge.value", // the plain number
  guaranteedRate: "summary.guaranteedRate", // the whole { value, display, source }
  ledger: "ledger", // a whole list
};
```

- A name matches `^[A-Za-z][A-Za-z0-9_]{0,63}$`.
- A path is 1 to 200 characters: a key, then any number of `.key` or `[n]`
  steps. A key matches `^[A-Za-z_][A-Za-z0-9_]*$` and is not `__proto__`,
  `constructor` or `prototype`; `n` is `0` or a number without a leading
  zero, at most 6 digits.
- The first key may not be `document`: page-only content is never
  returned.
- A table is a plain object. Never use `__proto__` as a name, as for
  `outputNames`: `{ __proto__: { … } }` sets the table's prototype and the
  build refuses it, but JavaScript ignores `{ __proto__: "text" }`
  entirely, so that line is silently dropped and nothing can refuse it.
- An empty table (`{}`) writes nothing: the release is byte for byte the
  one built without it. A table written has 1 to 200 entries.
- Every path must resolve in the model of every saved case. The build
  walks each one with own properties only, as the portal does: a key step
  needs an object that has the key, an index step a list that has the
  index. A `null` at the end of a path is accepted (and returned as
  `null`); a `null` part way along is not. A product with a non-empty table
  needs at least one saved case. The build stops with a message naming the
  entry, the path, the case and where the walk stopped.

At request time the portal walks the same paths in the request's model,
after the model check and hash. A path that does not resolve is a release
fault: the request is answered 500 `response_data_missing`. That is why the
build insists on every saved case: a value present only for some requests
(a joint owner's age) needs a path that ends at a value every model has,
`null` included, never a step through something that may be missing.

What the build check cannot prove: it only shows that each path resolves
in the models of the SAVED cases, not in every model a request can
produce. The main risk is an index step into a list whose length depends
on the request. `parties[2].age.value` builds when every saved case has a
joint annuitant (a third party), and then a request without one gets a
500 `response_data_missing`. The same goes for a value that is `null` for
some requests and an object for others: if `rider` is `null` unless the
request has the rider, a `rider.<anything>` path builds when every saved
case has it, and then fails for a request without. So:

- prefer a field every model always has (the `summary` figures);
- return a whole list (`ledger`, `parties`) rather than one indexed row of
  it;
- before listing a value that depends on the kind of request (a joint
  annuitant or not, the rider or not), add a saved case for each
  kind, so the build checks the path in each.

A non-empty table is written as `responseData` on each operation, keys
sorted, in `release.json` and `contract.json`: after `workbook` and
`outputNames` for schemaVersion 1, after `runs` and `runOrder` for
schemaVersion 2.

```json
"operations": { "illustrate": { "workbook": { "inputs": [], "outputs": [] }, "outputNames": { "Ledger": "ledger" }, "responseData": { "issueAge": "summary.issueAge.value" } } }
"operations": { "illustrate": { "runs": { "current": { "service": "contractValues", "label": "Current scenario" } }, "runOrder": ["current"], "responseData": { "issueAge": "summary.issueAge.value" } } }
```

A release that carries `responseData` needs a portal that knows the key; a
portal from before it refuses the release (503 for that product only).
`src/response-data.ts` holds these checks.

## Runtime contract 2: services and runs

A **service** is a Coherent workbook service the release calls: one
address the portal admin fills in when connecting the release, with the
workbook inputs it takes and the outputs `shape` reads. A **run** is one
call to one service with one set of inputs. Two runs may use the same
service.

For example, an annuity illustrated under a current and a guaranteed
scenario, with rates from a separate workbook, has two services and three
runs:

| Run | Service | Inputs |
|---|---|---|
| `current` | `contractValues` | the request's values, `PerfScenario` 1 |
| `guaranteed` | `contractValues` | the same, `PerfScenario` 0 |
| `rates` | `rates` | duration, premium, product code |

The admin enters two addresses (one per service), and each request makes
three calls. `prepare` returns the inputs for each run; `shape` gets every
run's answer.

Rules (`src/runs.ts`):

- Service and run names match `^[a-z][A-Za-z0-9]*$`. 1 to 4 services per
  release, 1 to 4 runs per operation.
- Every service and run has a `label`, shown in the admin: a string of 1
  to 60 UTF-16 code units (JavaScript's `length`), equal to its own
  `trim()`, with no character matching `/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u`
  (controls, format characters such as bidi overrides, zero-width spaces
  and joiners, the byte order mark and the soft hyphen, and line and
  paragraph separators). This is the portal's rule.
- Each service's `workbook` has `inputs` and `outputs`: lists of names,
  neither empty, no name twice.
- Each run names a declared service. Every service is used by at least one
  run.
- The order services and runs are written in `product.ts` is their
  declared order: the order the admin shows them in, used in headers and
  request logs, and the order `shape` receives the answers in. The author
  writes no order list; the build records the order as explicit lists,
  `serviceOrder` and each operation's `runOrder`, in `release.json` and
  `contract.json`. The portal stores the manifest as PostgreSQL `jsonb`,
  which does not keep key order, so anything reading a built manifest
  takes the order from those lists, never from the order of keys.
- `prepare` must return exactly the operation's runs, none missing and none
  extra, each run with only its service's declared inputs.
- If two runs of one service are answered by different workbook versions
  (`version_id`, `version` or `compiler_version`), the portal refuses the
  request; the kit refuses such a saved case.

In `product.ts`:

```ts
import type { ProductDefinition2 } from "@illustrata/illustrations-kit/types";

const product: ProductDefinition2 = {
  runtimeContract: 2,
  clientKey: CLIENT_KEY,
  productKey: PRODUCT_KEY,
  contractVersion: CONTRACT_VERSION,
  services: {
    contractValues: { label: "Contract values", workbook: { inputs: CV_INPUTS, outputs: ["Ledger", "MVA"] } },
    rates: { label: "Rates", workbook: { inputs: RATE_INPUTS, outputs: ["Rates"] } },
  },
  operations: {
    illustrate: {
      runs: {
        current: { service: "contractValues", label: "Current scenario" },
        guaranteed: { service: "contractValues", label: "Guaranteed scenario" },
        rates: { service: "rates", label: "Rates" },
      },
      requestSchema: requestSchema(),
      modelSchema: modelSchema(),
      requestFields: REQUEST_FIELDS,
    },
  },
  documents: { ... },
  constants: [ ... ],
  derivations: [ ... ],
};
```

The kit's own tests carry a small made-up contract 2 product
(`tests/sample-runs/`).

## The folder

`npx --no-install illustrations build-release` writes
`dist/releases/<definitionKey>/<releaseId>/` for each product:

| Path | What it is |
|---|---|
| `release.json` | The manifest. Uploaded last. |
| `logic.mjs` | The mapping code: one ES module with no imports. |
| `contract.json` | Contract 1: `{ schemaVersion: 1, definitionKey, contractVersion, operations, documents, constants, derivations }`: for each operation the workbook input and output names (then `outputNames` when `response.ts` renames something, then `responseData` when it lists model values) and the request and model JSON Schemas; then the same `documents`, `constants` and `derivations` as `release.json`, so they are part of the release ID. Contract 2: `{ schemaVersion: 2, definitionKey, contractVersion, services, serviceOrder, operations, documents, constants, derivations }`: `services` and `serviceOrder` as in `release.json`, and for each operation `{ runs, runOrder, responseData, request, model }` (`responseData` only when `response.ts` lists model values), `runs`, `runOrder` and `responseData` as in `release.json`. `contract.json` must carry every one of these fields, with the same `schemaVersion` as `release.json`; objects are compared without regard to key order, the order lists in order. The build, the folder check and the publisher refuse a release whose `contract.json` lacks one or whose `release.json` and `contract.json` differ in any of them. |
| `documents/<name>/...` | Each declared document's Typst sources, fonts and images. Absent while a product has no pages. |
| `fixtures/<case>.json` | Each saved case: request, and each call's workbook outputs and Coherent's response metadata. |
| `fixtures/<case>.model.json` | The approved model for that case. |
| `review.json` | Only for a product with `review.ts`: the PDF design review's inputs, base cases and placeholder rules (below, "`review.json`"). |
| `assets/build-source.json` | Only in a Dev build (`docs/PUBLISHING.md`, "Dev builds"): exactly `{"version":1,"ref":"refs/heads/<branch>"}` and a line break, keys in that order, so each branch's build has its own release ID. Only the branch: never a commit, a time or a run. The portal's runtime, renderer, replay and design review never read it. Every other build refuses it. |

Allowed file types, and the content type recorded for each: `.json`
`application/json`, `.mjs` `text/javascript`, `.typ` `text/plain`, `.ttf`
`font/ttf`, `.otf` `font/otf`, `.svg` `image/svg+xml`, `.png` `image/png`.
Any other file fails the build. Paths match
`^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$`, with no `.` or `..` segment. In a
Dev build they also may not hold `--dev--` or `--next--`, which would read
as a channel's name in the bucket.

## `release.json`

Two-space indent, a trailing newline, and the keys in exactly this order
(`services` and `serviceOrder` only in schemaVersion 2):

| Key | Value |
|---|---|
| `schemaVersion` | `1` for runtime contract 1, `2` for runtime contract 2 |
| `kind` | `"product-definition"` |
| `definitionKey` | `<clientKey>--<productKey>`; for a build of a release channel, `<clientKey>--<channel>--<productKey>`, with a channel the kit knows (`next`, and `dev` for Dev builds; `docs/PUBLISHING.md`, "Channels" and "Dev builds"). The build, the folder check and the publisher refuse any other form. `contract.json` repeats it, so it is part of the release ID |
| `clientKey`, `productKey` | as above, plain in a channel's build too |
| `contractVersion` | e.g. `"1.0"` |
| `runtime` | `{ "contract": 1 }` or `{ "contract": 2 }`, equal to `schemaVersion` |
| `services` | schemaVersion 2 only: for each service, `{ "label", "workbook": { "inputs": [...], "outputs": [...] } }`, then `"outputNames"` when `response.ts` renames something of that service |
| `serviceOrder` | schemaVersion 2 only: the service names in declared order, each key of `services` exactly once |
| `operations` | schemaVersion 1: for each operation, `{ "workbook": { "inputs": [...], "outputs": [...] } }`: the workbook input names prepare sends and the output names shape reads, then `"outputNames"` when `response.ts` renames something, then `"responseData"` when it lists model values to return. schemaVersion 2: for each operation, exactly `{ "runs": { <run>: { "service", "label" } }, "runOrder": [...] }`, then `"responseData"` when `response.ts` lists model values; `runOrder` is the run names in declared order, each key of `runs` exactly once |
| `documents` | for each document, `{ "entry", "engine": "typst", "engineVersion": "0.15.1" }`; `entry` is a path in `files`. `{}` when there are no pages yet |
| `constants` | `[{ "name", "value", "reason" }]`: every value the release supplies itself |
| `derivations` | `[{ "name", "rule", "reason" }]`: every rule the release applies itself |
| `sourceRepository` | `"<owner>/<name>"` of the repository on GitHub, letter case included, from `illustrata.sourceRepository` in `package.json`. In GitHub Actions the build and the publisher refuse any other than the repository the run is for, and the portal registers a release only from the repository it knows for the client key. It is in no hashed file, so it is not part of the release ID (`docs/PUBLISHING.md`, "A release published with the wrong repository") |
| `sourceCommit` | the 40-character commit the release was built from: HEAD, when the working tree has no changed or untracked file and, in CI, HEAD is `GITHUB_SHA` (`src/source.ts`). Otherwise `null`, and the publisher refuses the release |
| `files` | every file except `release.json`: `{ "path", "sha256", "size", "contentType" }`, keys in that order, sorted by `path` in plain code-point order |
| `releaseId` | lower-case hex SHA-256 of `JSON.stringify(files)` |
| `build` | only in CI: `{ "number", "runId", "builtAt", "summary" }`. Not part of the release ID. A Dev build's `summary` has no control, invisible formatting, text-direction or line separator character (the build drops them) |
| `source` | only for a Dev build in CI, last: `{ "channel": "dev", "ref": "refs/heads/<branch>", "repositoryId", "runId", "runAttempt" }`, keys in that order. `ref` is the branch in `assets/build-source.json`, `runId` equals `build.runId`, `repositoryId` is a positive whole number and `runAttempt` 1 to 1000. Not part of the release ID; a release already published is compared without it. Every other build refuses it |

Constant and derivation names match `^[a-z][A-Za-z0-9]*$` and are unique
across both lists.

`schemaVersion` 2 requires `runtime.contract` 2 and the reverse;
`services` and `serviceOrder` are required for 2 and not allowed for 1,
as is `runOrder` in an operation. An order list that is missing, holds
something other than text, names a service or run twice, leaves one out or
names one that is not declared is refused. The build, the folder check
(`verify-release`) and the publisher refuse anything else, and check the
service and run rules above. `outputNames` is optional in both versions,
only next to `workbook` (after it), and must follow the rules in
"Renaming outputs" with its keys sorted; the same three refuse one that
does not, and a `contract.json` whose `outputNames` differ from
`release.json`'s. `responseData` is optional in both versions, only on an
operation, last (after `workbook` and any `outputNames` for 1, after `runs`
and `runOrder` for 2), and must follow the rules in "Returning model
values" with its keys sorted; the same three refuse one that does not, and
a `contract.json` whose `responseData` differs from `release.json`'s. The
kit writes `services` and `runs` with
their keys in the order of the lists; the publisher treats a file whose
keys are in another order as not canonical.

The file list and release ID use the same method as the releases of
`@illustrata/client-sdk`. The method is copied, not imported.

## `logic.mjs`

Runtime contract 1:

```js
export default {
  runtimeContract: 1,
  contractVersion: "1.0",
  operations: {
    illustrate: {
      prepare(request, context) {}, // -> { ok: true, inputs } or { ok: false, problems: [{ field, message }] }
      shape(outputs, request, context) {}, // -> the model; throws on a bad workbook answer
    },
  },
};
```

- `request` is the caller's JSON body. `outputs` is Coherent's
  `response_data.outputs`.
- `context` is `{ "preparedOn": "yyyy-mm-dd", "workbookVersion": "0.8.0" }`,
  set by the portal. `preparedOn` is the US Eastern date of the call.
  `workbookVersion` is the version label Coherent returned, or `null`; it is
  always `null` for `prepare`. Nothing else is in it.
- `prepare` checks the request and returns the workbook inputs, or every
  problem, field by field. It never throws for a bad request.
- `shape` returns the model. It throws when the workbook's answer cannot be
  used.

Runtime contract 2 (`Logic2`, `Operation2`, `Context2` and `Answer` in the
kit's `types` entry):

```js
export default {
  runtimeContract: 2,
  contractVersion: "1.0",
  operations: {
    illustrate: {
      prepare(request, context) {}, // -> { ok: true, runs: { <run>: { inputs } } } or { ok: false, problems }
      shape(answers, request, context) {}, // answers: { <run>: { outputs, workbookVersion } } -> the model
    },
  },
};
```

- `context` is `{ "preparedOn": "yyyy-mm-dd" }` only, for both steps.
- `prepare` returns the inputs of every declared run, and nothing else.
- `answers` holds every run's answer, in declared order (`runOrder`):
  `outputs` is that call's `response_data.outputs`, `workbookVersion` its
  version label or `null`.

A sketch, for the scenario-plus-rates example:

```ts
const prepare = (request: unknown, context: Context2): PrepareResult2 => {
  const problems = check(request);
  if (problems.length) return { ok: false, problems };
  const inputs = contractValueInputs(request, context.preparedOn);
  return {
    ok: true,
    runs: {
      current: { inputs: { ...inputs, PerfScenario: 1 } },
      guaranteed: { inputs: { ...inputs, PerfScenario: 0 } },
      rates: { inputs: rateInputs(request) },
    },
  };
};

const shape = (answers: Record<string, Answer>, request: unknown, context: Context2): Model => ({
  modelVersion: "1.0",
  cashValue: n.output(cv, "current:Ledger[7].Cash Value", format.wholeDollars),
  // ...
});
```

The mapping code may not read the clock, the network, the file system,
`process`, timers or randomness, and may not import anything. The kit
bundles each product's `logic.ts` with esbuild and then parses the result
and refuses: any `import`, `export ... from`, `import()`, `import.meta` or
`require`; `Date`, `performance`, the timer functions, `process`, `fetch`
and other network objects, `Buffer`, `globalThis` and its aliases, `eval`,
`Function`, `WebAssembly`, `Intl`, `Reflect`, `Proxy`, `crypto`,
`Math.random`, the `constructor` and `__proto__` properties (also as text
put together from literals, such as `"constr" + "uctor"`), a computed
property of a function written in place, and the locale methods
(`localeCompare`, `toLocaleString`, `toLocaleUpperCase`,
`toLocaleLowerCase`, `toLocaleDateString`, `toLocaleTimeString`). The
logic runtime on AWS runs the file in a locked-down process as well; the
build check is a guard for honest authors that catches mistakes early, it
is not the security boundary.

The bundle may hold only the repository's own files and two modules of the
kit: `@illustrata/illustrations-kit/num` and
`@illustrata/illustrations-kit/design` (`types` is types only and adds
nothing). The build refuses any other kit module, any other npm package and
any file outside the repository (`src/bundle.ts`).

The bundle is built with the repository root as esbuild's working
directory, and the kit's two modules are labelled `// kit/num.ts` and
`// kit/design.ts` wherever npm installed them, so the release ID does not
depend on where the build is started or where the kit is. It does depend
on the kit's `num` and `design` and on its esbuild version, which a kit
upgrade changes only when its changelog says so.

Text files are LF (`.gitattributes`), and the build refuses a `.json`,
`.mjs`, `.ts` or `.typ` file with a carriage return that goes into the
release or into `logic.mjs`.

## The model

A JSON object with a top-level string `modelVersion` and **no bare numbers**.
Every number is a `Num`:

```json
{ "value": 97276.15, "display": "$97,276", "source": { "kind": "output", "ref": "Ledger[1].Cash Surrender Value" } }
```

- A `Num` has exactly the keys `value` (a finite number), `display` (the text
  to print, rounded once, in the output mapping) and `source`.
- `source` has exactly `kind` and `ref`. `kind` is one of:
  - `output`: for runtime contract 1, `ref` starts with a declared workbook
    output name, optionally followed by `[index]` and `.column` parts
    (`Ledger[3].Cash Surrender Value`). For runtime contract 2, `ref` names
    the run first: `<run>:<Output><path>` (`current:Ledger[7].Cash Value`),
    where the run is declared and the output is declared for that run's
    service. The path after `<run>:<Output>` must match
    `/^(?:\[[0-9]+\]|\.[^[\]:\p{Cc}]+)*$/u` (the portal's rule): `[index]`
    parts and `.column` parts, a column name holding no `[`, `]`, `:` or
    control character. A contract 2 ref without `<run>:` is refused. The
    product's `numBuilders` can be typed with the run-qualified names
    (`numBuilders<"current:Ledger" | "rates:Rates", ...>()`);
  - `request`: `ref` is a request field name;
  - `constant`: `ref` is a name in `release.json` `constants`;
  - `derivation`: `ref` is a name in `release.json` `derivations`.
- Everything else is a string, a boolean, `null`, an array or an object.
  Dates are strings.
- The keys `value`, `display` and `source` are kept for `Num`s: any object
  with one of them is checked as a `Num`.
- A top-level `document` key, when present, is page-only content and must
  be an object. The pages print from it, and it is never returned in the
  JSON answer: `responseData` may not list a path into it. The rest of the
  model is returned only where `responseData` lists it (above, "Returning
  model values"). `hashes.model` is the hash of the whole model,
  `document` included.

The logic runtime refuses a model with a bare number or a malformed `Num`.
The backend refuses one whose constant, derivation or output is not
declared. The kit runs both checks, and the `document` rule, on every
saved case at build time (`src/checks.ts`), and walks every
`responseData` path in every saved case's model (`src/response-data.ts`).

## Saved cases

`products/<key>/fixtures/`:

| File | What it is |
|---|---|
| `<case>.json` | Contract 1: `{ request, outputs, responseMeta }`, captured from a real call. Contract 2: exactly `{ request, answers: { <run>: { inputs, outputs, responseMeta } } }`, one answer for every declared run and no other; `inputs` is what was sent to Coherent for that answer. `outputs` are every output Coherent sent, untrimmed (the rename checks rely on them). The models of these cases are what every `responseData` path is checked against, so they should include the cases a path could fail on (no joint owner, no rider) |
| `context.json` | `{ "preparedOn": "yyyy-mm-dd" }`: the date the cases were captured |
| `<case>.model.json` | The approved model, written only by `npx --no-install illustrations approve-fixtures` |
| `<case>.expected.json` | Optional, product-specific expected values a product's own tests compare with. Not part of the release |

For a contract 1 case, `prepare` gets `{ preparedOn, workbookVersion: null }`
and `shape` gets `{ preparedOn, workbookVersion: responseMeta.version }`, as
the portal would send. For a contract 2 case both get `{ preparedOn }`, and
each answer's `workbookVersion` is its own `responseMeta.version`. The
build fails if any case's model differs from its approved model, has a bare
number or names an undeclared source, and, for contract 2, if `prepare`
returns other runs or inputs than declared, a run's saved `inputs` are not
deeply equal to what `prepare` returns for the case's request and context
(key order aside), an answer lacks a declared output of its run's service,
or two runs of one service were answered by different workbook versions.
The saved inputs tie each answer to the run that produced it: answers
saved under each other's run names fail.

## Pages

A document's Typst sources must not import packages or use
`datetime.today()`: the renderer on staging refuses both, while the
standard Typst program allows them. The build fails on either. A template
reads the model as:

```typst
#let m = json(bytes(sys.inputs.at("data")))
```

and prints each number's `display`.

The renderer passes the model in `data` and nothing else. For local
printing, a document may also accept the model from a file: when
`sys.inputs.at("model-file", default: none)` is set, it names a JSON file
in the document's root (`docs/WORKING.md`, "Print locally"). The input
`model-file` is only ever set by the kit, never by the portal.

## `review.json`

A product may have `products/<key>/review.ts`, exporting one value, `review`
(`Review` in `@illustrata/illustrations-kit/review`). The build writes it
into the release as `review.json`, a file in `files` like `contract.json`
(so it is part of the release ID), not a key of `release.json`. The portal's
PDF design review reads it: the admin builds its input form from it, the
backend its design renders. A release without it cannot be opened in the
review tool.

Like `response.ts` it is data read at build time: never bundled into
`logic.mjs` (the build refuses a `logic.mjs` that reaches it), and
`review.ts` exports nothing else.

```json
{
  "reviewVersion": 1,
  "document": "illustration",
  "operation": "illustrate",
  "sections": [{ "id": "glwb", "label": "GLWB rider", "showWhen": { "field": "Rider", "equals": "GLWB" } }],
  "inputs": [{ "field": "GLWB_StartYear", "section": "glwb", "control": "number", "min": 1, "max": 30, "step": 1 }],
  "groups": [{ "id": "allocation", "label": "Allocation", "rule": { "kind": "sum", "equals": 100 } }],
  "bases": [{ "when": { "field": "Rider", "equals": "GLWB" }, "case": "glwb" }],
  "defaultCase": "base",
  "placeholder": {
    "keepColumns": { "Ledger": ["End of Year", "Age"] },
    "set": [{ "when": { "field": "Rider", "equals": "GLWB" }, "run": "current", "output": "Rates", "match": { "Segment": "Bonus" }, "column": "Rate", "value": 0.12 }]
  }
}
```

| Key | What it is |
|---|---|
| `reviewVersion` | `1` |
| `document` | a declared document, the one the review prints |
| `operation` | a declared operation, whose request the inputs edit |
| `sections` | `{ id, label, description?, showWhen? }`, in the order shown; `id` matches `^[a-z][a-z0-9-]*$`, unique; every section has inputs |
| `inputs` | `{ field, section, control, label?, help?, options?, min?, max?, step?, unit?, group?, showWhen?, sample? }`, in the order shown within their sections. `field` is a property of the operation's request schema, shown once. `control` is one of `select`, `number`, `toggle`, `date`, `text` (a new kind is a portal change). Labels, help, options and limits left out come from the request schema. `options` (`{ value, label }`, values in the schema's enum) only on a `select`; a `select` without them needs a schema enum. `min`, `max`, `step` only on a `number`. `sample` (never `null`; an option of a `select`, a number within `min` and `max`, a boolean for a `toggle`, `yyyy-mm-dd` for a `date`, text otherwise) is what the review tool fills in when a change shows the input while it is empty |
| `groups` | optional, `{ id, label, rule: { kind: "sum", equals } }`: number inputs edited together and applied only when they add up to `equals` (the allocation split). Each group has at least two inputs |
| `bases` | `{ when, case }`: the saved case a request starts from, the first whose condition holds |
| `defaultCase` | the saved case when no `bases` entry holds |
| `placeholder` | `{ keepColumns, set }`: the rules design mode applies to the base case's answers (below) |

A condition (`showWhen`, `when`) is `{ field, equals }`, `{ field,
notEquals }`, `{ field, in: [...] }`, `{ all: [...] }` or `{ any: [...] }`.
It reads `request[field]` with strict equality; a missing field is
`undefined`, which equals nothing. Every field it names is a request
schema property, and every value is text, a number, a boolean or `null`.
Every `case` and `defaultCase` is a saved case shipped in the release
(`fixtures/<case>.json`). The build, and `verify-release` on a built
folder, refuse anything else (`src/review.ts`, `reviewProblems`). The
build also refuses a `keepColumns` key that no saved case's output has (a
misspelt column keeps nothing); an output no saved case has is a warning.

Size limits (the portal's readers refuse a file that breaks one, so the
kit refuses it first; `REVIEW_LIMITS` in `src/review.ts`):

| What | Limit |
|---|---|
| section and group ids | `^[a-z][a-z0-9-]*$`, at most 100 characters |
| field names, output names, columns, `match` keys | at most 200 characters |
| labels (sections, groups, inputs, options) | not empty, at most 200 characters |
| `unit` | at most 40 characters |
| `description`, `help` | at most 2000 characters |
| `document`, `operation`, `run` | at most 100 characters |
| every list (and `keepColumns`, `match`) | at most 1000 entries |
| conditions | `all`, `any` and `in` lists not empty; at most 8 levels of `all`/`any`, the top condition included |
| case names | `^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$` |
| `sample` | text, a number or a boolean, never `null` |

How `review.json` may change. `reviewVersion` is a major
version. The portal reads the versions it knows, ignores keys it does not
know within them, and refuses any other version ("review_version_unsupported":
the release cannot be reviewed until the portal is updated). A key that
only changes how the form looks (help, labels, a sample) may be added as
an optional key within a version, once the portal knows it. Anything that
changes what a design render prints (bases, placeholder behaviour,
conditions) needs a new `reviewVersion`, and a portal that reads it before
the first release that uses it is published. The kit refuses keys it does
not know, so a new key needs a kit that has it.

Samples keep every single change printable. From each base case's request,
the build tries every other option of every shown select and toggle, fills
the samples of the inputs that change shows (`fillRevealedSamples`: shown
now, hidden before, empty), and runs `prepare`. It refuses the release when
`prepare` rejects a field the change showed: one with no sample, or whose
sample is refused (`src/release.ts`, `revealProblems`). Rejections of fields
that were already shown are the product's own rules and are not reported.

## Design mode

Design mode prints a release's pages without calling Coherent: the
product's own `prepare` and `shape` and its own Typst, on placeholder
answers. It is how the portal's PDF design review shows a draft request,
and how a reviewer sees which pages and rows a request gives before any
number is calculated. It applies only to a product with `review.ts`.

The placeholder answers (`@illustrata/illustrations-kit/placeholders`; the
portal has the same algorithm, and both are tested against the same vector
file) are the base case's
captured outputs with every number set to 0, walking lists and objects,
except:

- `keepColumns`: for an output, the keys left as captured at any depth
  (`["End of Year", "Age"]`), or `["*"]` for the whole output. Text,
  booleans and `null` are never changed;
- `set`: then, in order, values put back: `{ when?, run?, output, match?,
  column?, value }`. A rule applies when its `when` holds for the request
  and, for runtime contract 2, `run` is the run (absent: every run; a
  contract 1 rule with `run` never applies). For a table output it sets
  `column` in every row whose keys equal all of `match`; for any other
  output it replaces the output with `value`. A rule for an output that
  is absent, or a table rule that matches no row, is an error.

Keep what the pages are built from (row years, ages, segment names, the
keys `shape` finds rows by) and `set` what the pages branch on (a rate
that decides whether a row shows), including a value that happens to be 0
(the build's trace, below, refuses a page that branches on a blanked
value). The values are not printed.

The portal renders a request edited in the review tool on its base
case's answers (`caseFor`), not on answers for that request. What the
kept columns hold is therefore the base case's: a ledger's rows and ages
would be the base person's. A product whose rows or ages follow the
request rebuilds them in `shape` in design mode from the request
(`designLedgerRows` in `@illustrata/illustrations-kit/design`, for a ledger
of Issue, contract years and Maturity rows, with a derivation declared for
it), and chooses `bases` for what it cannot rebuild (a chart with a point
per guarantee year: its base follows the guarantee period).
`docs/WORKBENCH.md` has the checklist.

`shape` gets the workbook version `"design"`: in the context for runtime
contract 1, in each run's answer for runtime contract 2
(`isDesignPreview` in `@illustrata/illustrations-kit/design`). It then:

- prints every number derived from Coherent's outputs as a blank with
  `blank` (`@illustrata/illustrations-kit/num`): the value 0, the display an
  em dash (U+2014), the source kept, and every text built from such a number
  with it. Numbers from the request, the release's constants and the kept
  columns stay real. A chart's axis ticks use `blankLabel`: the value kept,
  the label blank;
- sets `document.designPreview` to `true`. It is absent otherwise, so the
  approved models do not change. The model schema allows it. The
  templates print a light "Design preview: values are not calculated"
  line at the top of every page when it is set.

The build runs design mode on every saved case of a product with
`review.ts` (`src/release.ts`, `designModelsFor`), twice where they
differ: on the case's own answers, and on its base case's answers
(`caseFor` of its request), as the review tool renders it. Each model
must pass every model check, the model schema and
`document.designPreview`, and:

- every number read from an output prints as a blank, except a column
  `keepColumns` keeps (`designBlankProblems`);
- nothing changes when every blanked number is 7 instead of 0 (the
  trace, `designTraceProblems`): a derived number or a text that prints a
  workbook figure, or a row, page or flag that follows one, is refused.
  Blank it in `shape`, or `set` the value the page branches on;
- every number the real answer's model reads from a kept column (a
  ledger's years and ages) prints the same at the same place
  (`designStructureProblems`, against `fixtures/<case>.model.json`).

It checks every font file of the reviewed document has U+2014.
`npx --no-install illustrations build-release` then prints each design model
with Typst (`src/design-check.ts`): it must print without error, with
blanks, the mark on every page, element IDs used once each
(`docs/PAGES.md`), and the real answer's element IDs in the same order (the
same pages, ledger rows, banners and info rows). The publish job, which has
no Typst, builds with `--skip-design-print`; the test job before it has
printed the same models. A product whose design mode fails cannot be built.

To look at a case in design mode:
`npx --no-install illustrations print <product> <case> --design --png /tmp/pages`.

### Sample values

Blank pages hide what a chart or table will look like. A product whose
`review.ts` sets `sampleValues: true` lets the workbench show the base
case's captured numbers instead ("Show sample values" in design mode,
offered only where the product has no calculation connected). The numbers
are a saved example's, so they do not follow the request; the structure
still does.

The portal then sends the workbook version `"sample"` (reserved, like
`"design"`) and the base case's outputs unblanked, with the `set` rules
applied (`sampleOutputs` in `@illustrata/illustrations-kit/placeholders`;
the portal's copy is checked against the shared vectors' `samples`).
`isDesignPreview` is true for both versions; `isSamplePreview` only for
`"sample"`. In sample mode `shape`:

- rebuilds the structure as in design mode, with
  `designLedgerRows(rows, columns, issueAge, { keepValues: true })` so each
  rebuilt row keeps its base row's numbers;
- prints numbers as they are (no `blank` or `blankLabel`);
- sets `document.designPreview` and `document.samplePreview` to `true`
  (both in the model schema). `design-mark` in `lib/review.typ` then
  prints "Sample values: hypothetical, not calculated" on every page.

The build checks every saved case in sample mode too, on its own and on its
base case's answers: the model checks, both flags, and the real answer's
years, ages and element IDs; the print check requires the sample mark on
every page. `sampleValues` is optional within `reviewVersion` 1: it changes
no design render, and an older portal ignores it. Because the numbers are
shown, a client's saved cases should hold realistic figures.

### Trace map

The portal's PDF trace (Request Logs, "Trace PDF") prints a logged call's
PDF again from the model the log kept and lets staff click an element to
see the values it printed and where each came from. Every model number
already carries its source (`output`, `request`, `constant`,
`derivation`); the trace map says which model values each labelled element
prints. It is `trace` in `review.ts`, a list of rules:

```ts
const trace: NonNullable<Review["trace"]> = [
  // One rule per element pattern; the first match wins.
  { element: "cover.title", model: ["product.name"], kind: "constant", ref: "productName" },
  { element: "guaranteed.ledger.row.{year}", model: ["ledger[{year}].guaranteed"] },
  { element: "*.footer", model: ["document.footer.preparedOn"], kind: "text", note: "The day of the call." },
];
```

- `element` matches element IDs segment by segment: a literal, `*` (any
  one segment), `{name}` (any one segment, captured), or a final `**` (one
  or more segments).
- `model` lists paths into the model: keys, `[n]`, `[*]` and `[key=value]`
  (value compared as text or as its review key, so `{role}` captured from
  `cover.party.owner` matches `label: "Owner"`). Captures fill `{name}`.
- A path that reaches a number (`{ value, display, source }`) reports that
  number with its own source. A path that reaches text, a number or a
  boolean reports it with the rule's `kind` (default `text`) and `ref`. A
  path that reaches an object or list reports every number under it.
- `note` is shown with the element (how a value is worked out, what a
  banner means). Keep `ref` a field, output or declaration name where there
  is one.
- Text and plain values take the rule's `ref`, and the portal looks an
  `output` ref up in the logged answer as written. A rule whose `ref` names
  a whole table (`ref: "Ledger"`) and also reaches a text value, such as a
  row's year label, shows that whole table as the label's source. Point such
  a rule only at the numbers, which name their own cells, or give the text
  its own rule; say in `note` where a label comes from.
- One rule applies to an element, so every text value an element prints
  shares that rule's `ref`. Keep it short (`Owner_*, Agent_* fields`), since
  the portal shows it on each value, and put exact field names in `note`.

An element no rule matches is template text. The build validates the rules
(`traceProblems`, limits in `TRACE_LIMITS`); `designCaseSuite` runs every
saved case through them and fails on a rule that never matches an element or
whose paths never reach a value (`traceCoverage`), and lists unmatched
elements. `trace` is optional within `reviewVersion` 1: it changes no
render, and a portal without the PDF trace ignores it. The resolver is
`traceElements` in `@illustrata/illustrations-kit/trace`; the portal runs
the same vectors (`tests/trace-vectors.json`, a byte-identical copy in the
monorepo's `packages/db/src/design-review/trace-vectors.json`).
