/* The sample contract 2 product's entry (see product.ts): prepare from
   cv-inputs.ts and shape from data.ts, as in a product. */

import type { Logic2 } from "@illustrata/illustrations-kit/types";
import { prepare } from "./cv-inputs.ts";
import { shape } from "./data.ts";

export { REQUEST_FIELDS } from "./cv-inputs.ts";

const logic: Logic2 = {
  runtimeContract: 2,
  contractVersion: "1.0",
  operations: { illustrate: { prepare, shape } },
};

export default logic;
