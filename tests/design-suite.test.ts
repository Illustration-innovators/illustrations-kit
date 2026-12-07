/* The design suite client repositories run (src/design-suite.ts), run on
   the document sample as a product's tests/design.test.ts would. Needs
   Typst 0.15.1. */

import { designCaseSuite } from "../src/design-suite.ts";
import { sampleKey, sampleRoot } from "./sample-product.ts";

await designCaseSuite(sampleRoot, sampleKey, { print: ["joint", "single"] });
