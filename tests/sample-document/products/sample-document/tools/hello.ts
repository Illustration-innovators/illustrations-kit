/* A tool for the tests of `illustrations tool`: prints a code point every
   font of the document has. */

import { join } from "node:path";
import { commonCodePoints, findProjectRoot } from "@illustrata/illustrations-kit/testing";

const fonts: string = join(findProjectRoot(import.meta.url), "products", "sample-document", "documents", "illustration", "fonts");
console.log(`em dash: ${commonCodePoints([join(fonts, "oswald-400.ttf")]).has(0x2014)}`);
