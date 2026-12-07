/* The sample's model, built from the request and the workbook's answer: a
   Ledger (an Issue row, contract years, a Maturity row) and a Rate. */

import { designLedgerRows, isDesignPreview } from "@illustrata/illustrations-kit/design";
import { blank, format, numBuilders, type Num } from "@illustrata/illustrations-kit/num";
import type { Context, Model } from "@illustrata/illustrations-kit/types";
import type { REQUEST_FIELDS } from "./cv-inputs.ts";

export const WORKBOOK_OUTPUTS = ["Ledger", "Rate"] as const;
export const MATURITY_AGE = 100;

interface Row extends Record<string, unknown> {
  "Contract Year": number | "Issue" | "Maturity";
  Age: number;
  Value: number;
}

const n = numBuilders<(typeof WORKBOOK_OUTPUTS)[number], (typeof REQUEST_FIELDS)[number], "maturityAge", "yearsToMaturity" | "designLedger">();

export function shape(outputs: unknown, request: unknown, context: Context): Model {
  const o = outputs as { Ledger?: Row[]; Rate?: number };
  if (!Array.isArray(o?.Ledger) || o.Ledger.length === 0 || typeof o.Rate !== "number") throw new Error("the answer needs a Ledger and a Rate");
  const r = request as { Premium: number; IssueAge: number; OwnerType: string; OwnerName: string; JointName?: string | null };
  // Design mode: the workbook's figures print as blanks, and the ledger's
  // rows and ages follow the request (derivation designLedger).
  const design = isDesignPreview(context);
  const figure = (x: Num) => (design ? blank(x) : x);
  const rows = design ? designLedgerRows(o.Ledger, { year: "Contract Year", age: "Age", issue: "Issue", maturity: "Maturity" }, r.IssueAge) : o.Ledger;
  const model: Model = {
    modelVersion: "1.0",
    productName: "Sample Deferred Annuity",
    preparedOn: context.preparedOn,
    summary: {
      premium: n.request(r.Premium, "Premium", format.wholeDollars),
      issueAge: n.request(r.IssueAge, "IssueAge", format.wholeNumber),
      maturityAge: n.constant(MATURITY_AGE, "maturityAge", format.wholeNumber),
      yearsToMaturity: n.derivation(MATURITY_AGE - r.IssueAge, "yearsToMaturity", format.wholeNumber),
      rate: figure(n.output(o.Rate, "Rate", format.percent2)),
    },
    ledger: rows.map((row, i) => ({
      year: String(row["Contract Year"]),
      age: design ? n.derivation(row.Age, "designLedger", format.wholeNumber) : n.output(row.Age, `Ledger[${i}].Age`, format.wholeNumber),
      accountValue: figure(n.output(row.Value, `Ledger[${i}].Value`, format.wholeDollars)),
    })),
    document: { owner: r.OwnerName, jointOwner: r.OwnerType === "Joint" ? (r.JointName ?? null) : null, footer: "Made up for the kit's tests." },
  };
  return design ? { ...model, document: { ...(model.document as object), designPreview: true } } : model;
}
