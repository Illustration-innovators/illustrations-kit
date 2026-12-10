/* Test support for a product's design mode (docs/FORMAT.md, "Design
   mode"; docs/WORKBENCH.md), called by every reviewed product's
   tests/design.test.ts. It registers vitest tests, so it is an entry of
   its own (@illustrata/illustrations-kit/testing/design).

   For a product with review.ts, designCaseSuite checks every saved case,
   as the portal's PDF workbench renders it: on the case's own answers,
   and on its base case's answers (caseFor) when that is another case,
   because the review tool renders an edited request on its base case's
   blanked answers. Every such model:
   - passes the build's design checks (src/release.ts, designModelsFor:
     the model checks, every workbook figure blank except the kept
     columns, nothing printed that follows a blanked value, the real
     answer's years and ages);
   - has the real answer's page structure: the same element IDs in the
     same order (the same pages, ledger rows, banners, info rows, cover
     selections), from the Typst program's layout, unique in each render;
   - keeps the request's values;
   and every single change from a base case keeps printing: each field the
   change shows has a sample prepare accepts (revealProblems). It prints
   the named cases in design mode as the build does (src/design-check.ts). */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkDesignPrint, elementIdDifference } from "./design-check.ts";
import { fontCodePoints } from "./fonts.ts";
import { jsonText, listCases } from "./fixtures.ts";
import { BLANK_DISPLAY } from "./num.ts";
import { caseModelText, documentOf, reviewElementProblems, reviewElements } from "./print.ts";
import { designBlankProblems, designModelsFor, loadProduct, loadSourceLogic, numsOf, productDirFor, revealProblems, type DesignModel } from "./release.ts";
import { loadReviewExport, type ReviewFileV1 } from "./review.ts";
import type { Model } from "./types.ts";
import { traceCoverage } from "./trace.ts";
import { REVIEW_TYP } from "./package.ts";

/** Declares the suite for one product of the repository at repoRoot; await
 *  it at the top of the test file. `print` names the saved cases to print. */
export async function designCaseSuite(repoRoot: string, productKey: string, options: { print: string[] }): Promise<void> {
  const productDir = productDirFor(repoRoot, productKey);
  const cases = listCases(productDir);
  const product = await loadProduct(repoRoot, productKey);
  const logic = await loadSourceLogic(repoRoot, productKey);
  const review = (await loadReviewExport(productDir)) as ReviewFileV1;
  const doc = documentOf(repoRoot, product, review.document);
  let models: DesignModel[] = [];
  let buildError: unknown = null;
  try {
    models = designModelsFor(product, logic, review, productDir, cases);
  } catch (error) {
    buildError = error;
  }
  const own = (name: string) => models.find((m) => m.name === name && m.base === name && !m.sample)!.model;
  const ownSample = (name: string) => models.find((m) => m.name === name && m.base === name && m.sample)?.model;
  const label = (m: DesignModel) => (m.base === m.name ? m.name : `${m.name} on ${m.base}`);

  describe(`${productKey}: design mode`, () => {
    it("passes the build's design checks for every saved case, on its own and on its base case's answers (designModelsFor)", () => {
      expect(buildError instanceof Error ? buildError.message : buildError).toBeNull();
      expect(models.filter((m) => m.base === m.name && !m.sample).map((m) => m.name)).toEqual(cases);
      if (review.sampleValues) expect(models.filter((m) => m.base === m.name && m.sample).map((m) => m.name)).toEqual(cases);
    });

    it("carries lib/review.typ exactly as the installed kit's (npx --no-install illustrations copy-typst)", () => {
      expect(readFileSync(join(doc.dir, "lib", "review.typ"), "utf8")).toBe(readFileSync(REVIEW_TYP, "utf8"));
    });

    it("every single change from a base case keeps printing: each field it shows has a sample prepare accepts (revealProblems)", () => {
      expect(revealProblems(product, logic, review, productDir)).toEqual([]);
      const bare = { ...review, inputs: review.inputs.map(({ sample: _sample, ...input }) => input) } as ReviewFileV1;
      const showsInputs = review.inputs.some((i) => i.sample !== undefined);
      if (showsInputs) expect(revealProblems(product, logic, bare, productDir).length).toBeGreaterThan(0);
    });

    it("has the em dash in every font of the document", () => {
      const fonts = readdirSync(join(doc.dir, "fonts")).filter((f) => /\.(ttf|otf)$/i.test(f));
      expect(fonts.length).toBeGreaterThan(0);
      for (const font of fonts) expect(fontCodePoints(readFileSync(join(doc.dir, "fonts", font))).has(BLANK_DISPLAY.codePointAt(0)!), font).toBe(true);
    });

    it.runIf(Array.isArray(review.trace))("trace map: every rule applies to an element and reaches page data in some saved case; elements without a rule are template text", () => {
      const renders = cases.map((name) => {
        const text = caseModelText(productDir, name);
        return { elementIds: reviewElements(doc, text).map((e) => e.id), model: JSON.parse(text) as unknown };
      });
      const coverage = traceCoverage(review.trace ?? [], renders);
      const show = (i: number) => `${i}: ${review.trace![i]!.element}`;
      expect(coverage.unusedRules.map(show), "rules that match no element").toEqual([]);
      expect(coverage.emptyRules.map(show), "rules that reach no page data").toEqual([]);
      if (coverage.unmapped.length > 0) console.info(`${productKey}: elements traced as template text: ${coverage.unmapped.join(", ")}`);
    });

    describe.each(cases)("case %s", (name) => {
      const real = () => JSON.parse(caseModelText(productDir, name)) as Model;
      const renders = () => models.filter((m) => m.name === name && !m.sample);
      const samples = () => models.filter((m) => m.name === name && m.sample);

      it("marks the model as a design preview, and the real model not", () => {
        expect((own(name).document as Record<string, unknown>).designPreview).toBe(true);
        expect(Object.hasOwn(real().document as object, "designPreview")).toBe(false);
      });

      it("prints every workbook figure as a blank, except the columns review.ts keeps", () => {
        for (const m of renders()) expect(designBlankProblems(m.model, review), label(m)).toEqual([]);
      });

      it("keeps the request's values", () => {
        const values = (m: Model) => numsOf(m).filter(({ num }) => num.source.kind === "request").map(({ path, num }) => `${path} ${num.display}`);
        for (const m of renders()) expect(values(m.model), label(m)).toEqual(values(real()));
      });

      it.runIf(review.sampleValues === true)("in sample mode keeps the request's values and the real answer's element IDs, and prints the base case's numbers", () => {
        const values = (m: Model) => numsOf(m).filter(({ num }) => num.source.kind === "request").map(({ path, num }) => `${path} ${num.display}`);
        const realIds = reviewElements(doc, caseModelText(productDir, name));
        for (const m of samples()) {
          expect(values(m.model), label(m)).toEqual(values(real()));
          expect(elementIdDifference(reviewElements(doc, jsonText(m.model)).map((e) => e.id), realIds.map((e) => e.id)), label(m)).toBeNull();
        }
        const own = ownSample(name)!;
        expect(designBlankProblems(own, review).length, "sample mode prints the numbers").toBeGreaterThan(0);
      });

      it("has the real answer's page structure on its own and on its base case's answers: the same element IDs, unique in each render", () => {
        const realIds = reviewElements(doc, caseModelText(productDir, name));
        expect(reviewElementProblems(realIds)).toEqual([]);
        for (const m of renders()) {
          const designIds = reviewElements(doc, jsonText(m.model));
          expect(reviewElementProblems(designIds), label(m)).toEqual([]);
          expect(elementIdDifference(designIds.map((e) => e.id), realIds.map((e) => e.id)), label(m)).toBeNull();
        }
      });
    });

    describe.each(options.print)("printed in design mode: %s", (name) => {
      it("prints with blanks, the design preview mark on every page and the real render's element IDs", async () => {
        const result = await checkDesignPrint(repoRoot, product, review, own(name), real(name));
        expect(result.problems).toEqual([]);
        expect(result.pageCount).toBe(((own(name).document as { pages?: string[] }).pages ?? []).length || result.pageCount);
      });

      it.runIf(review.sampleValues === true)("prints sample values with the sample mark on every page and the real render's element IDs", async () => {
        const result = await checkDesignPrint(repoRoot, product, review, ownSample(name)!, real(name), { sample: true });
        expect(result.problems).toEqual([]);
      });
    });

    function real(name: string): Model {
      return JSON.parse(caseModelText(productDir, name)) as Model;
    }
  });
}
