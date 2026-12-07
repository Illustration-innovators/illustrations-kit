/* The sample contract 1 product's entry (see product.ts): prepare and
   shape in one file. The model has a top-level document key, the
   page-only part a real product keeps for its pages. */

import { isDesignPreview } from "@illustrata/illustrations-kit/design";
import { blank, format, numBuilders, type Num } from "@illustrata/illustrations-kit/num";
import type { Context, Logic, Model, PrepareResult, RequestProblem } from "@illustrata/illustrations-kit/types";

export const REQUEST_FIELDS = ["Premium", "Years"] as const;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const n = numBuilders<"Ledger" | "Rate", (typeof REQUEST_FIELDS)[number], never, never>();

function prepare(request: unknown, _context: Context): PrepareResult {
  const problems: RequestProblem[] = [];
  const r = isObject(request) ? request : {};
  if (typeof r.Premium !== "number" || !(r.Premium > 0)) problems.push({ field: "Premium", message: "must be a number above 0" });
  if (typeof r.Years !== "number" || !Number.isInteger(r.Years) || r.Years < 1 || r.Years > 10) problems.push({ field: "Years", message: "must be a whole number from 1 to 10" });
  if (problems.length) return { ok: false, problems };
  return { ok: true, inputs: { Premium: r.Premium, Years: r.Years } };
}

function shape(outputs: unknown, request: unknown, context: Context): Model {
  const o = isObject(outputs) ? outputs : {};
  const rows = Array.isArray(o.Ledger) ? o.Ledger : [];
  if (rows.length === 0 || typeof o.Rate !== "number") throw new Error("the answer needs a Ledger and a Rate");
  // Design mode (src/design.ts): Coherent's values print as blanks; the
  // years (kept by the review's placeholder rules) and the premium stay.
  const design = isDesignPreview(context);
  const coherent = (x: Num) => (design ? blank(x) : x);
  const ledger = rows.map((row: { Year: number; Value: number }, i: number) => ({
    year: n.output(row.Year, `Ledger[${i}].Year`, format.wholeNumber),
    accountValue: coherent(n.output(row.Value, `Ledger[${i}].Value`, format.wholeDollars)),
  }));
  const model: Model = {
    modelVersion: "1",
    preparedOn: context.preparedOn,
    premium: n.request((request as { Premium: number }).Premium, "Premium", format.wholeDollars),
    rate: coherent(n.output(o.Rate, "Rate", format.percent2)),
    ledger,
    document: { footer: "Sample Fixed Annuity. Made up for the kit's tests." },
  };
  // Design mode only: the pages print the design preview mark.
  return design ? { ...model, document: { ...(model.document as object), designPreview: true } } : model;
}

const logic: Logic = {
  runtimeContract: 1,
  contractVersion: "1.0",
  operations: { illustrate: { prepare, shape } },
};

export default logic;
