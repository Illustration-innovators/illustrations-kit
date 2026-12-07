/* The sample contract 2 product's data: the model built from the request
   and the cv outputs (as a product's data.ts). */

import { isDesignPreview } from "@illustrata/illustrations-kit/design";
import { blank, format, numBuilders, type Num } from "@illustrata/illustrations-kit/num";
import type { Answer, Context2, Model } from "@illustrata/illustrations-kit/types";
import type { REQUEST_FIELDS } from "./cv-inputs.ts";
import { ledger, rate } from "./cv-outputs.ts";

const PRODUCT_NAME = "Sample Index Annuity";

type Run = "current" | "guaranteed" | "rates";
const n = numBuilders<`${"current" | "guaranteed"}:Ledger` | "rates:Rates", (typeof REQUEST_FIELDS)[number], "productName", never>();

export function shape(answers: Record<string, Answer>, request: unknown, context: Context2): Model {
  const current = ledger(answers, "current");
  const guaranteed = ledger(answers, "guaranteed");
  if (guaranteed.length !== current.length) throw new Error("the current and guaranteed ledgers have different lengths");
  const r = rate(answers);
  const premium = (request as { Premium: number }).Premium;
  // Design mode (src/design.ts): Coherent's values print as blanks; the
  // years (kept by the review's placeholder rules) and the premium stay.
  const design = isDesignPreview(answers);
  const coherent = (x: Num) => (design ? blank(x) : x);
  const rows: { year: Num; current: Num; guaranteed: Num }[] = current.map((row, i) => ({
    year: n.output(row.Year, `current:Ledger[${i}].Year`, format.wholeNumber),
    current: coherent(n.output(row.Value, `current:Ledger[${i}].Value`, format.wholeDollars)),
    guaranteed: coherent(n.output(guaranteed[i]!.Value, `guaranteed:Ledger[${i}].Value`, format.wholeDollars)),
  }));
  const versions: Record<Run, string | null> = {
    current: answers.current?.workbookVersion ?? null,
    guaranteed: answers.guaranteed?.workbookVersion ?? null,
    rates: answers.rates?.workbookVersion ?? null,
  };
  return {
    modelVersion: "1.0",
    productName: PRODUCT_NAME,
    preparedOn: context.preparedOn,
    premium: n.request(premium, "Premium", format.wholeDollars),
    rate: coherent(n.output(r, "rates:Rates[0].Rate", format.percent2)),
    rows,
    workbookVersions: versions,
    ...(design ? { document: { designPreview: true } } : {}),
  };
}
