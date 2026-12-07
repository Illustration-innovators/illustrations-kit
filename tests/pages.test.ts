/* The document sample printed, against its stored page text, as a client
   product's page tests do. Needs Typst 0.15.1. */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { listCases } from "../src/fixtures.ts";
import { documentOf, pagesPath, pdfText, printCaseBytes } from "../src/print.ts";
import { sampleDir, sampleProduct, sampleRoot } from "./sample-product.ts";

describe("the document sample's pages", () => {
  const doc = documentOf(sampleRoot, sampleProduct);
  it.each(listCases(sampleDir))("case %s prints its stored page text", async (name) => {
    expect({ document: doc.name, ...(await pdfText(await printCaseBytes(doc, sampleDir, name))) }).toStrictEqual(JSON.parse(readFileSync(pagesPath(sampleDir, name, doc.name), "utf8")));
  });
});
