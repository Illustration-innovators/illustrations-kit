/* The entry bundled into the sample's logic.mjs. */

import type { Logic } from "@illustrata/illustrations-kit/types";
import { prepare } from "./cv-inputs.ts";
import { shape } from "./data.ts";
import { CONTRACT_VERSION } from "./version.ts";

const logic: Logic = { runtimeContract: 1, contractVersion: CONTRACT_VERSION, operations: { illustrate: { prepare, shape } } };

export default logic;
