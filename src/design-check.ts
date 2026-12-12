/* The printed half of the design-mode check (docs/FORMAT.md, "Design
   mode"). src/release.ts builds and checks each saved case's design-mode
   model; this prints each one with the Typst program, as the portal's
   renderer would, and fails on what the renderer would refuse or the
   review tool could not use:
   - a print error or warning, or a character the fonts lack;
   - no em dash (U+2014) printed: the blanks did not reach the pages;
   - a page without the "Design preview" mark;
   - an element ID that breaks the pattern or is used twice in one render
     (lib/review.typ, review-el);
   - given the real answer's model, element IDs that differ from the real
     render's: design mode must have the real answer's pages, ledger rows,
     banners and info rows, also for a case rendered on its base case's
     answers as the review tool does (src/release.ts, designModelsFor).

   `npx --no-install illustrations build-release` runs it for every product with review.ts. It
   needs Typst; `--skip-design-print` skips it. The publish job
   skips it: it installs no Typst, and runs only after the test job, whose
   build prints the same models. */

import { jsonText } from "./fixtures.ts";
import { BLANK_DISPLAY } from "./num.ts";
import { documentOf, pdfText, printModelBytes, reviewElementProblems, reviewElements } from "./print.ts";
import { readGolden } from "./fixtures.ts";
import { productPath } from "./layout.ts";
import type { DesignModel } from "./release.ts";
import type { ReviewFileV1 } from "./review.ts";
import type { AnyProductDefinition, Model } from "./types.ts";

/** The words the design preview mark prints on every page. */
export const DESIGN_MARK = "Design preview: values are not calculated";

/** The words the mark prints on every page in sample mode. */
export const SAMPLE_MARK = "Sample values: hypothetical, not calculated";

/** The element IDs two renders differ by, for a message: the first place
 *  they part, and what each has that the other lacks. */
export function elementIdDifference(design: readonly string[], real: readonly string[]): string | null {
  if (design.length === real.length && design.every((id, i) => id === real[i])) return null;
  const at = design.findIndex((id, i) => id !== real[i]);
  const missing = real.filter((id) => !design.includes(id));
  const extra = design.filter((id) => !real.includes(id));
  return [
    `the element IDs differ from the real render's (${design.length} against ${real.length}; first at position ${at < 0 ? Math.min(design.length, real.length) : at})`,
    missing.length ? `missing ${missing.slice(0, 8).join(", ")}${missing.length > 8 ? ", ..." : ""}` : "",
    extra.length ? `extra ${extra.slice(0, 8).join(", ")}${extra.length > 8 ? ", ..." : ""}` : "",
  ].filter(Boolean).join("; ");
}

/** Prints one design-mode model and returns its problems (none when it
 *  passes), with its page count and element count. With `real`, the real
 *  answer's model, its element IDs must be the real render's. */
export async function checkDesignPrint(
  repoRoot: string,
  product: AnyProductDefinition,
  review: ReviewFileV1,
  model: Model,
  real?: Model,
  options: { sample?: boolean } = {},
): Promise<{ problems: string[]; pageCount: number; elements: number }> {
  const mark = options.sample ? SAMPLE_MARK : DESIGN_MARK;
  const doc = documentOf(repoRoot, product, review.document);
  const text = jsonText(model);
  const problems: string[] = [];
  let pageCount = 0;
  try {
    const { pageCount: count, pages } = await pdfText(await printModelBytes(doc, text));
    pageCount = count;
    if (!options.sample && !pages.some((p) => p.includes(BLANK_DISPLAY))) problems.push(`no page prints a blank (${BLANK_DISPLAY})`);
    pages.forEach((p, i) => {
      if (!p.replace(/\s+/g, " ").includes(mark)) problems.push(`page ${i + 1} has no "${mark}" mark`);
    });
  } catch (error) {
    problems.push(`the print failed: ${error instanceof Error ? error.message : String(error)}`);
    return { problems, pageCount, elements: 0 };
  }
  const elements = reviewElements(doc, text);
  problems.push(...reviewElementProblems(elements));
  if (real) {
    const difference = elementIdDifference(elements.map((e) => e.id), reviewElements(doc, jsonText(real)).map((e) => e.id));
    if (difference) problems.push(difference);
  }
  return { problems, pageCount, elements: elements.length };
}

/** Prints every design-mode model of a built release, each against its
 *  case's approved real model (fixtures/<case>.model.json); throws listing
 *  each that fails, else returns a line per model. */
export async function checkDesignPrints(repoRoot: string, product: AnyProductDefinition, review: ReviewFileV1, models: DesignModel[], productDir: string): Promise<string[]> {
  const failures: string[] = [];
  const summary: string[] = [];
  for (const { name, base, model, sample } of models) {
    const label = `${base === name ? name : `${name} on ${base}`}${sample ? " (sample values)" : ""}`;
    const result = await checkDesignPrint(repoRoot, product, review, model, readGolden(productDir, name) as Model, { sample: sample === true });
    if (result.problems.length) failures.push(`case ${label}:\n  ${result.problems.join("\n  ")}`);
    else summary.push(`${label} (${result.pageCount} pages, ${result.elements} elements)`);
  }
  if (failures.length) throw new Error(`Design mode does not print for ${productPath(repoRoot, product.productKey)}:\n${failures.join("\n")}`);
  return summary;
}
