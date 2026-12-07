/* A made-up runtime contract 1 product with everything a release can hold:
   a Typst document, a constant, derivations, saved cases, response.ts and
   review.ts. For the kit's own tests only. */

import type { ProductDefinition } from "@illustrata/illustrations-kit/types";
import { OWNER_TYPES, REQUEST_FIELDS, WORKBOOK_INPUTS } from "./cv-inputs.ts";
import { MATURITY_AGE, WORKBOOK_OUTPUTS } from "./data.ts";
import { CLIENT_KEY, CONTRACT_VERSION, PRODUCT_KEY } from "./version.ts";

const product: ProductDefinition = {
  clientKey: CLIENT_KEY,
  productKey: PRODUCT_KEY,
  contractVersion: CONTRACT_VERSION,
  operations: {
    illustrate: {
      workbook: { inputs: WORKBOOK_INPUTS, outputs: WORKBOOK_OUTPUTS },
      requestSchema: {
        type: "object",
        required: ["Premium", "IssueAge", "OwnerType", "OwnerName"],
        properties: {
          Premium: { type: "number", exclusiveMinimum: 0 },
          IssueAge: { type: "integer", minimum: 0, maximum: 98 },
          OwnerType: { enum: OWNER_TYPES },
          OwnerName: { type: "string", minLength: 1 },
          JointName: { type: ["string", "null"] },
        },
        additionalProperties: false,
      },
      modelSchema: { type: "object", required: ["modelVersion", "summary", "ledger", "document"] },
      requestFields: REQUEST_FIELDS,
    },
  },
  documents: { illustration: { entry: "main.typ", engine: "typst", engineVersion: "0.15.1" } },
  constants: [{ name: "maturityAge", value: MATURITY_AGE, reason: "The age the sample contract matures at." }],
  derivations: [
    { name: "yearsToMaturity", rule: "maturityAge less the request's IssueAge", reason: "Printed in the summary; the sample workbook does not return it." },
    { name: "designLedger", rule: "Design mode only: the Ledger's rows and ages for the request's IssueAge", reason: "A design render uses another case's answers, so its ages follow the request." },
  ],
};

export default product;
