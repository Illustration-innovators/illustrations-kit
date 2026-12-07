/* The sample's design review. Every request starts from the case "single",
   which prints every contract year. The Ledger's years and ages are kept:
   the rows are built from them. */

import type { Review } from "@illustrata/illustrations-kit/review";
import { fieldIn, selectOptions } from "@illustrata/illustrations-kit/review-inputs";
import { OWNER_TYPES } from "./cv-inputs.ts";

export const review: Review = {
  reviewVersion: 1,
  document: "illustration",
  operation: "illustrate",
  sections: [
    { id: "contract", label: "Contract" },
    { id: "owners", label: "Owners" },
  ],
  inputs: [
    { field: "Premium", section: "contract", control: "number", min: 1, step: 1000, unit: "$" },
    { field: "IssueAge", section: "contract", control: "number" },
    { field: "OwnerType", section: "owners", control: "select", options: selectOptions(OWNER_TYPES, { Joint: "Joint owners" }) },
    { field: "OwnerName", section: "owners", control: "text" },
    { field: "JointName", section: "owners", control: "text", showWhen: fieldIn("OwnerType", ["Joint"]), sample: "Pat Sample" },
  ],
  bases: [],
  defaultCase: "single",
  placeholder: { keepColumns: { Ledger: ["Contract Year", "Age"] }, set: [] },
};
