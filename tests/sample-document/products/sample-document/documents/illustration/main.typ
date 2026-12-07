// One page for the kit's tests: the summary, the joint owner when there is
// one, and the ledger. Every number printed is a Num's display.

#import "lib/review.typ": design-mark, review-area, review-el, review-key

#let model-file = sys.inputs.at("model-file", default: none)
#let m = if model-file != none { json(model-file) } else { json(bytes(sys.inputs.at("data"))) }

#set document(title: m.productName)
#set page(width: 400pt, height: 300pt, margin: 24pt, footer: text(size: 7pt, m.document.footer))
#set text(font: "Oswald", size: 10pt, lang: "en", region: "US")

#place(top + right, design-mark(m, size: 7pt))
#review-el("values.title", text(size: 14pt, m.productName))
#review-el("values.summary")[
  Prepared on #m.preparedOn for #m.document.owner. Premium #m.summary.premium.display, rate #m.summary.rate.display, issue age #m.summary.issueAge.display, #m.summary.yearsToMaturity.display years to age #m.summary.maturityAge.display.
]
#if m.document.jointOwner != none { review-el("values.joint-owner")[Joint owner: #m.document.jointOwner] }

#table(
  columns: (80pt, 60pt, 80pt),
  rows: 16pt,
  inset: 3pt,
  [Year], [Age], [Value],
  ..m.ledger.map(row => (
    [#place(review-area("values.ledger.row." + review-key(row.year), 220pt, 16pt))#row.year],
    row.age.display,
    row.accountValue.display,
  )).flatten(),
)
