/* The made-up products the kit's tests build, bundle and check. Each is in
   tests/<sample>/products/<key>/, a folder laid out as a client repository
   of its own.

   - "sample-document" (runtime contract 1): everything a release can hold.
     A one-page Typst document, a constant, derivations, two saved cases,
     response.ts and review.ts, under a client key of its own.
   - "sample-one" (runtime contract 1): one call, a Ledger and a Rate, no
     document. Used for the response.ts tables and the document rule.
   - "sample-runs" (runtime contract 2): two services and three runs. The
     contract values service is called for a current and a guaranteed
     scenario, the rates service once. */

import { join } from "node:path";
import { loadProduct, loadSourceLogic } from "../src/release.ts";
import type { Logic, Logic2, ProductDefinition, ProductDefinition2 } from "../src/types.ts";
import { kitRoot } from "./helpers.ts";

export const sampleRoot = join(kitRoot, "tests", "sample-document");
export const sampleKey = "sample-document";
export const sampleDefinitionKey = "sample-carrier--sample-document";
export const sampleDir = join(sampleRoot, "products", sampleKey);
export const sampleProduct = (await loadProduct(sampleRoot, sampleKey)) as ProductDefinition;
export const sampleLogic = (await loadSourceLogic(sampleRoot, sampleKey)) as Logic;

export const runsRoot = join(kitRoot, "tests", "sample-runs");
export const runsKey = "sample-runs";
export const runsDefinitionKey = "sample-client--sample-runs";
export const runsDir = join(runsRoot, "products", runsKey);
export const runsProduct = (await loadProduct(runsRoot, runsKey)) as ProductDefinition2;
export const runsLogic = (await loadSourceLogic(runsRoot, runsKey)) as Logic2;

export const oneRoot = join(kitRoot, "tests", "sample-one");
export const oneKey = "sample-one";
export const oneDefinitionKey = "sample-client--sample-one";
export const oneDir = join(oneRoot, "products", oneKey);
export const oneProduct = (await loadProduct(oneRoot, oneKey)) as ProductDefinition;
