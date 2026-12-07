/* A made-up runtime contract 2 product, for the kit's own tests only. It is
   under tests/, not products/, so it is never built or published by
   the repository's commands.

   It has two services and three runs: the contract values service is
   called twice (the current and the guaranteed scenario, with the Scenario
   input changed), and the rates service once. */

import type { ProductDefinition2 } from "@illustrata/illustrations-kit/types";
import { REQUEST_FIELDS } from "./cv-inputs.ts";

const product: ProductDefinition2 = {
  runtimeContract: 2,
  clientKey: "sample-client",
  productKey: "sample-runs",
  contractVersion: "1.0",
  services: {
    values: { label: "Contract values", workbook: { inputs: ["Premium", "Years", "Scenario"], outputs: ["Ledger"] } },
    rates: { label: "Rates", workbook: { inputs: ["Years"], outputs: ["Rates"] } },
  },
  operations: {
    illustrate: {
      runs: {
        current: { service: "values", label: "Current scenario" },
        guaranteed: { service: "values", label: "Guaranteed scenario" },
        rates: { service: "rates", label: "Rates" },
      },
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
  constants: [{ name: "productName", value: "Sample Index Annuity", reason: "The product's printed name. Made up for the kit's tests." }],
  derivations: [],
};

export default product;
