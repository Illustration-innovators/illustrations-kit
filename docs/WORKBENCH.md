# The PDF workbench

The portal's PDF workbench (the PDF design review) lets staff open a
release, edit a request in a form, see the illustration it prints and pin
comments to page elements, round by round. It renders in one of two modes:

- **design mode**: no Coherent call. The release's own `prepare`, `shape`
  and Typst run on a saved case's captured answers with every number
  blanked, so each workbook figure prints as an em dash;
- **calculated mode**: a real Coherent call through the product's pinned
  path, as a JSON or PDF caller would get.

The workbench is a pre-production tool: the portal runs it on staging
(where releases are published) and refuses it in production. Calculated
mode needs the product's live pin on the round's release.

What a product needs for it lives in the client's repository: `review.ts`
(the form, the base cases and the placeholder rules), design mode in
`shape`, element labels in the templates, and saved cases. The format is in
`docs/FORMAT.md` ("`review.json`" and "Design mode"), the labels in
`docs/PAGES.md`. This page is the checklist. `docs/...` is the kit's, this
folder; `src/...` is in the kit's own repository.

## Structure follows the request

The workbench renders a request edited in the form on its **base case's**
answers (`caseFor`: the first `bases` entry whose condition holds, else
`defaultCase`), not on answers for that request. The kept columns
(`keepColumns`) are therefore the base case's. Two ways keep the pages
faithful, and a product usually needs both:

1. **Rebuild in `shape`** what follows the request: in design mode only,
   from the request and `preparedOn`. For an annuity ledger (an Issue row,
   contract years, a Maturity row, with ages), `designLedgerRows` in
   `@illustrata/illustrations-kit/design` gives the rows a real answer would
   have for the request's issue age, from the base case's rows. The product
   supplies the issue age rule (in `rules.ts`) and declares a derivation for
   it (`designLedger`, say), whose source the rebuilt years and ages carry.
2. **Choose bases** for what cannot be rebuilt: a chart with a point per
   guarantee year needs a base that follows the guarantee period; a page set
   that follows the product variant needs a base per variant. Each base
   should print every row a request could need (the youngest age, every
   contract year).

Never change what `shape` returns for a real answer to make design mode
work: the approved models (`fixtures/<case>.model.json`) must not change.

## Adding the workbench to a product

1. **Saved cases.** One for each kind of request whose pages differ: each
   product variant, an issue age old enough to drop ledger rows, joint
   owners and annuitants, an entity owner. The checks below prove design
   mode only for the saved requests.
2. **Labels.** `npx --no-install illustrations copy-typst <key>` writes the
   kit's `documents/<name>/lib/review.typ`. Label the elements (`review-el`,
   `review-area`), print the design mark in the page shell (`design-mark`),
   and list the IDs in the product's `docs/PAGES.md` (`docs/PAGES.md`,
   "Adding or changing a label"). The page tests must pass unchanged.
3. **Fonts.** Every font of the document has the em dash (U+2014).
4. **Design mode in `shape`.** `isDesignPreview` (from `.../design`); every
   number from the workbook through `blank`, chart ticks through
   `blankLabel` (from `.../num`); every text built from such a number blank
   too; `document.designPreview: true` only in design mode (and in the
   model schema). Rebuild what follows the request (above).
5. **`review.ts`.** Sections and inputs (`.../review-inputs` has
   `personInputs`, `selectOptions` and `fieldIn` for the usual blocks), a
   `sample` for every input a change can reveal, `groups` for inputs
   applied together, `bases` and `defaultCase`, and the placeholder
   rules: `keepColumns` for what the pages are built from, `set` for every
   workbook value a page branches on, a 0 included. Say why for each rule,
   in `review.ts` and the product's `docs/PAGES.md`.
6. **Tests.** `products/<key>/tests/design.test.ts` with
   `await designCaseSuite(repoRoot, "<key>", { print: [...] })` (from
   `.../testing/design`; `repoRoot` is `findProjectRoot(import.meta.url)`
   from `.../testing`). `doctor`, and so CI, requires it for every product
   with `review.ts`. Add a test that the product's own rebuild rule gives
   every saved case's own rows.
7. **Check.** `npm test`, `npx --no-install illustrations build-release`
   (prints every design model), and look at a few:
   `npx --no-install illustrations print <key> <case> --design --png /tmp/pages`.
8. **Docs.** The product's `docs/MODEL.md` ("Design mode": what is blank,
   what is rebuilt and its derivation) and `docs/PAGES.md` ("Design mode"
   and "Element IDs").
9. **Sample values (optional).** `sampleValues: true` in `review.ts`, and
   in `shape`: `isSamplePreview` turns off the blanking, passes
   `{ keepValues: true }` to `designLedgerRows` and sets
   `document.samplePreview: true` (and in the model schema). The workbench
   then offers "Show sample values" in design mode. The saved cases'
   numbers are what reviewers see, so keep them realistic
   (`docs/FORMAT.md`, "Sample values").
10. **Trace map (optional).** `trace` in `review.ts`: which model values
   each element prints, for the portal's PDF trace of logged calls
   (`docs/FORMAT.md`, "Trace map"). Row-level rules are enough: the trace
   lists every value in the row.

(`...` is `@illustrata/illustrations-kit`.)

Adding or changing `review.ts` changes the release ID (`review.json` is in
the release). How `review.json` may change over time is in
`docs/FORMAT.md` ("`review.json`"): a new key the form only shows is an
optional key within version 1; anything that changes what a design
render prints needs a new `reviewVersion` and a portal that reads it.

## What the build and the tests check

| Check | Where | Typst |
|---|---|---|
| `review.ts` against the request schema, outputs, runs, documents and saved cases; the size limits | `reviewProblems` (`src/review.ts`), the build and `verify-release` | no |
| every kept column exists in a saved case | `keepColumnProblems` (`src/release.ts`), the build | no |
| every review input's field is in every base case's request (`null` allowed), so the portal starts from the saved values | `baseFieldProblems` (`src/release.ts`), the build | no |
| every revealed input has a sample `prepare` accepts | `revealProblems`, the build | no |
| for every saved case, on its own and on its base case's answers: model checks, `designPreview`, workbook figures blank, nothing printed that follows a blanked value (the trace), the real answer's years and ages | `designModelsFor`, the build | no |
| the same renders have the real render's element IDs, in order, each used once, and print with blanks and the mark on every page | `checkDesignPrints` (`src/design-check.ts`) in `npx --no-install illustrations build-release`; `designCaseSuite` in `npm test` | yes |
| with `sampleValues`: every saved case in sample mode, on its own and on its base case's answers: model checks, `designPreview` and `samplePreview`, the real answer's years, ages and element IDs, and the sample mark on every page | `designModelsFor`, `checkDesignPrints`, `designCaseSuite` | the print, yes |
| with `trace`: the rules are valid; on every saved case each rule matches an element and reaches a value | `traceProblems` in the build; `traceCoverage` in `designCaseSuite` | no |
| the kit's placeholder rules, conditions, base choice and sample fill match the portal's | the kit's own tests, on a vector file shared with the portal | no |
| the kit's trace resolver matches the portal's | the kit's own tests, on `tests/trace-vectors.json` shared with the portal | no |
| every product with `review.ts` runs the design suite, and its `lib/review.typ` is the kit's | `npx --no-install illustrations doctor` | no |

The publish job has no Typst and builds with
`--skip-design-print`; the test job before it has run the Typst checks.

## Which releases the portal lists

The portal lists a product's releases in the PDF workbench only when it can
tell which definition belongs to the product: either the product is pinned
to a release of the definition, or the portal product's slug equals the
product key (the part of the definition key after `--`, so
`acme--fixed-annuity` for a portal product whose slug is `fixed-annuity`).
Choose product keys that match the portal's slugs, or pin the product
before its first review. A release channel's releases
(`acme--next--fixed-annuity`, `docs/PUBLISHING.md`, "Channels") are
listed only for a product pinned to one of them.
