/* The kit's lib/review.typ in the products' documents. A release is
   self-contained, so each reviewed document carries an exact copy of the
   installed kit's typst/review.typ. `illustrations copy-typst` writes it;
   the design suite and doctor compare it. A changed copy changes the
   product's release ID. */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { REVIEW_TYP } from "./package.ts";
import { documentOf } from "./print.ts";
import { productPath } from "./layout.ts";
import { loadProduct, productDirFor } from "./release.ts";
import { loadReviewExport, REVIEW_FILE } from "./review.ts";

export type TypstCopy = "missing" | "different" | "current";

/** The copy a document folder carries, against the installed kit's. */
export function reviewTypState(documentDir: string): TypstCopy {
  const path = join(documentDir, "lib", "review.typ");
  if (!existsSync(path)) return "missing";
  return readFileSync(path).equals(readFileSync(REVIEW_TYP)) ? "current" : "different";
}

/** The document review.ts reviews, else the named or only one. */
export async function reviewedDocument(repoRoot: string, productKey: string, name?: string) {
  const review = (await loadReviewExport(productDirFor(repoRoot, productKey))) as { document?: unknown } | null;
  const chosen = name ?? (typeof review?.document === "string" ? review.document : undefined);
  return documentOf(repoRoot, await loadProduct(repoRoot, productKey), chosen);
}

export const hasReview = (repoRoot: string, productKey: string) => existsSync(join(productDirFor(repoRoot, productKey), REVIEW_FILE));

/** Writes the installed kit's copy into one product's document. */
export async function copyReviewTyp(repoRoot: string, productKey: string, document?: string): Promise<string> {
  const doc = await reviewedDocument(repoRoot, productKey, document);
  const state = reviewTypState(doc.dir);
  const where = `${productPath(repoRoot, productKey)}/documents/${doc.name}/lib/review.typ`;
  if (state === "current") return `${where} is already the kit's`;
  const path = join(doc.dir, "lib", "review.typ");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, readFileSync(REVIEW_TYP));
  return `${where} ${state === "missing" ? "written" : "replaced"}. The product's release ID changes.`;
}
