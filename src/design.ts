/* Design mode: a product's own prepare and shape run on placeholder
   answers, so the pages can be reviewed without calling Coherent
   (docs/FORMAT.md, "Design mode").

   The portal (and the kit's build check) sends the workbook version
   "design" wherever shape reads a workbook version: in the context for
   runtime contract 1, in each run's answer for runtime contract 2. shape
   then prints every number derived from Coherent's outputs as a blank
   (src/num.ts, blank) and sets document.designPreview to true.

   This file is bundled into every product's logic.mjs, so it follows the
   mapping rules, and changing its code changes every product's release ID
   (AGENTS.md, "Byte stability"). */

import type { Answer, Context } from "./types.ts";

/** The workbook version that marks design mode. */
export const DESIGN_WORKBOOK_VERSION = "design";

/** The workbook version that marks sample mode: design mode that keeps the
 *  saved case's numbers instead of blanking them (docs/WORKBENCH.md,
 *  "Sample values"). Only a release whose review.ts sets `sampleValues`
 *  is rendered with it. */
export const SAMPLE_WORKBOOK_VERSION = "sample";

type PreviewSource = Context | Record<string, Answer> | null | undefined;

/** The workbook version shape reads: the context's for runtime contract 1,
 *  for runtime contract 2 the first run's that is "design" or "sample". */
function previewVersion(source: PreviewSource): string | null {
  if (typeof source !== "object" || source === null) return null;
  if (Object.hasOwn(source, "preparedOn") && Object.hasOwn(source, "workbookVersion")) {
    return (source as Context).workbookVersion;
  }
  for (const a of Object.values(source as Record<string, Answer>)) {
    if (typeof a === "object" && a !== null && (a.workbookVersion === DESIGN_WORKBOOK_VERSION || a.workbookVersion === SAMPLE_WORKBOOK_VERSION)) return a.workbookVersion;
  }
  return null;
}

/** True when shape runs in design mode or sample mode: for runtime
 *  contract 1 pass the context, for runtime contract 2 the answers. Both
 *  rebuild the structure for the request and set document.designPreview;
 *  only design mode blanks the numbers (isSamplePreview tells them apart). */
export function isDesignPreview(source: PreviewSource): boolean {
  const v = previewVersion(source);
  return v === DESIGN_WORKBOOK_VERSION || v === SAMPLE_WORKBOOK_VERSION;
}

/** True when shape runs in sample mode: the saved case's numbers are
 *  printed as they are (not blanked), the ledger keeps each row's values
 *  (designLedgerRows, keepValues) and document.samplePreview is set too. */
export function isSamplePreview(source: PreviewSource): boolean {
  return previewVersion(source) === SAMPLE_WORKBOOK_VERSION;
}

/** The columns of a ledger-like table output designLedgerRows rebuilds:
 *  the year column (a contract year, or the issue or maturity marker) and
 *  the age column. */
export interface LedgerColumns {
  year: string;
  age: string;
  /** The year column's value on the issue row ("Issue"). */
  issue: string;
  /** The year column's value on the maturity row ("Maturity"). */
  maturity: string;
}

/** Design mode's ledger for the request (docs/WORKBENCH.md, "Structure
 *  follows the request"). The portal renders a request edited in the
 *  review tool on a saved case's blanked answers (caseFor), so a ledger's
 *  rows and ages would otherwise be that saved case's. Given the base
 *  case's placeholder rows (the year and age columns kept by review.ts)
 *  and the request's issue age, returns the rows a real answer would
 *  have, on the usual pattern of an annuity ledger:
 *  - the issue row, at the issue age;
 *  - each contract year the base case prints whose age (issue age plus
 *    the year) is below the maturity age, in the base case's order;
 *  - the maturity row, at the base case's maturity age.
 *  Every other column is copied from the base case's first row, which in
 *  design mode is blank. With `keepValues` (sample mode) each row keeps
 *  its own base row's other columns instead: the issue row the base
 *  case's issue row, a contract year that year's row, the maturity row
 *  the base case's maturity row. Throws when the rows have no issue or maturity
 *  row (the product's review.ts must keep the year and age columns).
 *
 *  The base case must print every contract year a younger request would
 *  (choose bases accordingly); the PDF workbench check (src/release.ts,
 *  designModelsFor and designStructureProblems) compares every saved
 *  case's structure with its real answer. Call it in shape only in design mode: a real answer's rows are
 *  never changed. Bundled into logic.mjs, so it follows the mapping
 *  rules. */
export function designLedgerRows<Row extends Record<string, unknown>>(rows: readonly Row[], columns: LedgerColumns, issueAge: number, options: { keepValues?: boolean } = {}): Row[] {
  const issue = rows.find((r) => r[columns.year] === columns.issue);
  const maturity = rows.find((r) => r[columns.year] === columns.maturity);
  if (!issue || !maturity) throw new Error(`design mode: the ledger has no ${columns.issue} or ${columns.maturity} row (keep its ${columns.year} and ${columns.age} columns in review.ts)`);
  const maturityAge = maturity[columns.age];
  if (typeof maturityAge !== "number" || !Number.isInteger(issueAge)) throw new Error(`design mode: the ${columns.maturity} row's ${columns.age} and the issue age must be whole numbers`);
  const template = rows[0]!;
  const keep = options.keepValues === true;
  const row = (from: Row, year: unknown, age: number) => ({ ...(keep ? from : template), [columns.year]: year, [columns.age]: age }) as Row;
  const years = rows.filter((r): r is Row & Record<string, number> => typeof r[columns.year] === "number" && issueAge + (r[columns.year] as number) < maturityAge);
  return [row(issue, columns.issue, issueAge), ...years.map((r) => row(r, r[columns.year], issueAge + (r[columns.year] as number))), row(maturity, columns.maturity, maturityAge)];
}
