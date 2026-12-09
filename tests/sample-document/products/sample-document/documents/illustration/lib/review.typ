// Element labels for the PDF design review, and the design preview mark.
// This file is the kit's (kit/typst/review.typ); each document that is
// reviewed carries an exact copy as lib/review.typ (docs/PAGES.md,
// "Element IDs for the design review"). Change it here and copy it.
//
// `review-el(id, body)` puts `body` in a block (or, with `inline: true`, a
// box) labelled `rv:<id>`. The portal's renderer measures each labelled
// element from the laid-out pages, so a reviewer can select it and comment
// on it. With the label goes a `metadata(id)<review-el>` that prints
// nothing; the kit lists the IDs from it (kit/print.ts, reviewElements)
// and refuses an ID used twice in one render.
//
// Labels are always applied, never chosen by an input, and print nothing:
// the block has no spacing, inset or stroke, so the pages are laid out as
// without it.
//
// IDs: `<page>.<kind>[.<key>]`, lower-case [a-z0-9-] segments joined by
// ".", stable across releases and unique in one render (a repeated element
// gets a key: `values.guaranteed.row.7`).

#let review-id(id) = {
  assert(type(id) == str and id.match(regex("^[a-z0-9-]+(\.[a-z0-9-]+)*$")) != none,
    message: "A review element ID must be lower-case [a-z0-9-] segments joined by \".\": " + if type(id) == str { id } else { "(not text)" })
  id
}

#let review-tag(id) = [#metadata(id)<review-el>]

// A key for an ID from a text of the model or the template: lower case,
// every run of other characters a hyphen. "Premium Bonus Amount" ->
// "premium-bonus-amount", "Year 7" -> "year-7".
#let review-key(text) = lower(text).replace(regex("[^a-z0-9]+"), "-").trim("-")

// The plain text of simple content (text, spaces, sequences of them), for
// a key: [Free Withdrawals] -> "Free Withdrawals".
#let plain-text(body) = if type(body) == str { body } else if body.has("text") { body.text } else if body.has("children") { body.children.map(plain-text).join() } else if body.func() == [ ].func() { " " } else { "" }

// The ID prefix of a page from its page id: "nonGuaranteed" ->
// "non-guaranteed", "indexGrowth-index1" -> "index-growth-index1".
#let page-key(name) = review-key(name.replace(regex("[A-Z]"), c => "-" + lower(c.text)))

// A labelled element. `breakable: false` keeps it in one piece, for
// content in a region of fixed height (a grid cell), where a breakable
// block would stop at the region's end instead of running past it as the
// content alone does (and the layout marks would no longer see it).
#let review-el(id, body, inline: false, breakable: true) = {
  let id = review-id(id)
  if inline {
    [#review-tag(id)#box(body)#label("rv:" + id)]
  } else {
    [#review-tag(id)#block(above: 0pt, below: 0pt, breakable: breakable, body)#label("rv:" + id)]
  }
}

// A labelled area of a given size that prints nothing, for an element that
// is not one piece of content: a table row, whose cells are separate. Put
// it in a `place` so that it takes no room.
#let review-area(id, width, height) = {
  let id = review-id(id)
  [#block(above: 0pt, below: 0pt, width: width, height: height, review-tag(id))#label("rv:" + id)]
}

// The design preview mark: a light line of text, placed (it takes no
// room), printed only when the model's document.designPreview is true,
// which shape sets only in design and sample mode. In sample mode
// (document.samplePreview) it says the values are hypothetical.
#let design-mark(m, size: 9pt, fill: rgb("#B4B4B4")) = if m.document.at("designPreview", default: false) == true {
  let label = if m.document.at("samplePreview", default: false) == true [Sample values: hypothetical, not calculated] else [Design preview: values are not calculated]
  text(size: size, weight: 600, fill: fill, tracking: 0.04em, label)
}
