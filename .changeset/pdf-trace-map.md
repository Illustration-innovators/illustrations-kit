---
"@illustrata/illustrations-kit": minor
---

PDF trace map. A product's `review.ts` may set `trace`: rules saying which model values each labelled element prints, for the portal's PDF trace of logged calls (Request Logs, "Trace PDF"). New `/trace` entry: `traceElements`, `traceProblems`, `traceCoverage`, `matchElement`, `resolvePath`, `reviewKey`, `TRACE_LIMITS`. The build validates the rules and `designCaseSuite` checks them on every saved case. `review.json` carries `trace` (optional within `reviewVersion` 1), so a product that adds it gets a new release ID; nothing else changes and products without it build the same release IDs. A portal without the PDF trace ignores the key.
