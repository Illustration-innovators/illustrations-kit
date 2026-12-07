# Pages: element IDs for the PDF design review

The portal's PDF design review lets a reviewer select an element of a
printed page (a ledger row, the GLWB "Income Elected" banner, a cover
selection) and comment on it. The templates name those elements with
labels; the portal's renderer measures each labelled element on the laid
out pages and returns its boxes. Anything without a label can still be
commented on by box or text selection.

Each product lists its own IDs in `products/<key>/docs/PAGES.md`, "Element
IDs". `docs/...` below is the kit's, this folder.

## What a template may not contain

The build reads every `.typ` file of a document line by line and refuses a
package import (`#import "@preview/..."`, or `include`) and
`datetime.today()`, because the portal's renderer refuses both. It reads
comments too: `// datetime.today() is not allowed here` is refused. Word a
comment another way ("today's date").

## The helper

`typst/review.typ` is the kit's; each reviewed document carries an exact
copy as `documents/<name>/lib/review.typ` (a release is self-contained).
`npx --no-install illustrations copy-typst <product>` writes it. Never edit
the copy: the product's `tests/design.test.ts` and
`npx --no-install illustrations doctor` fail when it is not the installed
kit's.

- `review-el(id, body, inline: false, breakable: true)`: `body` in a block
  (with `inline: true` a box) labelled `rv:<id>`. The block has no
  spacing, inset or stroke, so the page is laid out as without it. In a
  region of fixed height (a grid cell with a fixed row), pass
  `breakable: false`: a breakable block would stop content too long for
  the page at the region's end instead of letting it run past, which the
  layout marks would no longer catch.
- `review-area(id, width, height)`: a labelled area that prints nothing,
  for an element that is not one piece of content. A table row's cells are
  separate, so a row is an area `place`d in its first cell over the whole
  row (`row-area` in each product's values page); it takes no room.
- `review-key(text)`: an ID key from a text: `"Premium Bonus Amount"` to
  `premium-bonus-amount`. `page-key(name)`: a page id as an ID prefix:
  `nonGuaranteed` to `non-guaranteed`. `plain-text(body)`: the text of
  simple content, for a key.
- `design-mark(m)`: the "Design preview: values are not calculated" line,
  printed only when the model's `document.designPreview` is true
  (`docs/FORMAT.md`, "Design mode").

Each label goes with a `metadata(id)<review-el>` that prints nothing, so
the kit can list the IDs of a render without knowing them
(`reviewElements` in `@illustrata/illustrations-kit/testing`).

## The ID convention

- `<page>.<kind>[.<key>]`: lower-case `[a-z0-9-]` segments joined by
  `.`. `<page>` is the page's key (the page id through `page-key`), or for
  something that may fall on either of two pages, its section
  (`key-terms.term.<term>`).
- Meaningful and stable across releases: named by what the element is,
  never by a line number or a position that moves with an edit. A key
  comes from the model's own key or label (`allocations.table.row.index2`,
  `guaranteed.info.premium-bonus-amount`, `guaranteed.ledger.row.7`).
- Unique in one render. A repeated element gets a key
  (`guaranteed.ledger.row.maturity`); an element on every page carries its
  page (`<page>.header`, `<page>.footer`).
- Always applied, never chosen by an input: the PDF does not depend on
  whether the portal asks for the elements.
- Layout neutral: adding a label changes no stored page text
  (`fixtures/<case>.<document>.pages.json`) and no layout or width mark.
  The page tests prove it on every saved case. It does change the release
  ID (the `.typ` files are in the release).

## How they are checked

- `review.typ` asserts every ID's pattern when it prints.
- `npx --no-install illustrations build-release` prints every saved case in
  design mode and fails on an ID used twice in one render, or on IDs that
  differ from the real render's.
- Each product's `tests/design.test.ts`, for every saved case, does the
  same: the IDs of the real render and of the design render are unique
  and identical, in the same order.
- Both render each saved case twice in design mode: on its own answers,
  and on its base case's (`caseFor`), which is how the review tool renders
  an edited request. So, for every saved request, design mode has the
  real answer's pages, ledger rows, banners and info rows, also when it
  borrows another case's answers. That proves it for the saved requests
  only: a request no saved case is like can still differ. Add a saved
  case for each kind of request whose structure differs (an older issue
  age with fewer ledger rows, a joint annuitant), and see
  `docs/WORKBENCH.md`.

## Adding or changing a label

1. Wrap the element in `review-el` (or place a `review-area`), with an ID
   that follows the convention.
2. `npm test`: the page tests must pass unchanged; if the stored page text
   or a layout mark changes, the label is not layout neutral (often a box
   in running text, or a breakable block in a fixed-height region).
3. Add the ID to the product's `docs/PAGES.md`, "Element IDs". A renamed
   ID no longer matches the comments made on it in earlier rounds (they
   keep pointing at their own stored render): rename only with a reason.
