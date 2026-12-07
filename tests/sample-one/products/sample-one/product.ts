/* A made-up runtime contract 1 product, for the kit's own tests only (the
   rename table in response.ts, the document key). It is under tests/,
   not products/, so the repository's commands never build or publish it.

   One Coherent call: a Ledger table (Year, Value, Charge) and a Rate. */

import type { ProductDefinition } from "@illustrata/illustrations-kit/types";
import { REQUEST_FIELDS } from "./logic.ts";

const product: ProductDefinition = {
  clientKey: "sample-client",
  productKey: "sample-one",
  contractVersion: "1.0",
  operations: {
    illustrate: {
      workbook: { inputs: ["Premium", "Years"], outputs: ["Ledger", "Rate"] },
      requestSchema: {
        type: "object",
        required: ["Premium", "Years"],
        properties: { Premium: { type: "number", exclusiveMinimum: 0 }, Years: { type: "integer", minimum: 1, maximum: 10 } },
        additionalProperties: false,
      },
      modelSchema: { type: "object", required: ["modelVersion"] },
      requestFields: REQUEST_FIELDS,
    },
  },
  documents: {},
  constants: [],
  derivations: [],
};

export default product;
