/* The shapes shared by every product (logic.mjs, release.json, the model:
   docs/FORMAT.md). Types only: nothing here is bundled into logic.mjs. */

/** Set by the portal for each call. Nothing else is in it. */
export interface Context {
  /** The US Eastern date at the time of the call, yyyy-mm-dd. */
  preparedOn: string;
  /** The version label Coherent returned; null for prepare. */
  workbookVersion: string | null;
}

/** One thing wrong with a request, for the caller. */
export interface RequestProblem {
  field: string;
  message: string;
}

export type PrepareResult =
  | { ok: true; inputs: Record<string, unknown> }
  | { ok: false; problems: RequestProblem[] };

/** A model: a JSON object with a string modelVersion and no bare numbers. */
export type Model = { modelVersion: string } & Record<string, unknown>;

export interface Operation {
  /** Checks the request and returns the workbook inputs, or every problem.
   *  Never throws for a bad request. */
  prepare(request: unknown, context: Context): PrepareResult;
  /** Builds the model from the workbook outputs. Throws on a bad workbook
   *  answer. */
  shape(outputs: unknown, request: unknown, context: Context): Model;
}

/** The default export of logic.mjs for runtime contract 1: one Coherent
 *  call per request. */
export interface Logic {
  runtimeContract: 1;
  contractVersion: string;
  operations: Record<string, Operation>;
}

/* ---------- runtime contract 2: several runs per request ---------- */

/** The context for contract 2. Each answer carries its own workbook
 *  version, so the context has only the date. */
export interface Context2 {
  /** The US Eastern date at the time of the call, yyyy-mm-dd. */
  preparedOn: string;
}

/** One run's answer, as shape receives it. */
export interface Answer {
  /** Coherent's response_data.outputs for this run. */
  outputs: Record<string, unknown>;
  /** The version label Coherent returned for this run, or null. */
  workbookVersion: string | null;
}

export type PrepareResult2 =
  | { ok: true; runs: Record<string, { inputs: Record<string, unknown> }> }
  | { ok: false; problems: RequestProblem[] };

export interface Operation2 {
  /** Checks the request and returns the inputs for every declared run, or
   *  every problem. Never throws for a bad request. Must return exactly the
   *  operation's declared runs, each with only its service's declared
   *  inputs. */
  prepare(request: unknown, context: Context2): PrepareResult2;
  /** Builds the model from every run's answer, keyed by run name in
   *  declared order. Throws on a bad workbook answer. */
  shape(answers: Record<string, Answer>, request: unknown, context: Context2): Model;
}

/** The default export of logic.mjs for runtime contract 2. */
export interface Logic2 {
  runtimeContract: 2;
  contractVersion: string;
  operations: Record<string, Operation2>;
}

export type AnyLogic = Logic | Logic2;

/** A value the release supplies itself (release.json "constants"). */
export interface ConstantDeclaration {
  name: string;
  value: unknown;
  reason: string;
}

/** A rule the release supplies itself (release.json "derivations"). */
export interface DerivationDeclaration {
  name: string;
  rule: string;
  reason: string;
}

export interface OperationDeclaration {
  workbook: { inputs: readonly string[]; outputs: readonly string[] };
  /** JSON Schema of the request body. */
  requestSchema: Record<string, unknown>;
  /** JSON Schema of the model shape returns. */
  modelSchema: Record<string, unknown>;
  /** Every field name the request may carry; a request source must be one. */
  requestFields: readonly string[];
}

export interface DocumentDeclaration {
  /** Path of the entry file, relative to documents/<name>/. */
  entry: string;
  engine: "typst";
  engineVersion: string;
}

/** The default export of products/<key>/product.ts for runtime contract 1:
 *  each operation makes one Coherent call. Leaving runtimeContract out
 *  means 1. */
export interface ProductDefinition {
  runtimeContract?: 1;
  clientKey: string;
  productKey: string;
  contractVersion: string;
  operations: Record<string, OperationDeclaration>;
  /** Documents built from documents/<name>/. May be empty. */
  documents: Record<string, DocumentDeclaration>;
  constants: readonly ConstantDeclaration[];
  derivations: readonly DerivationDeclaration[];
}

/** A Coherent workbook service a contract 2 release calls: one address in
 *  the portal's connection. Two runs may use the same service. */
export interface ServiceDeclaration {
  /** Shown in the admin: 1 to 60 UTF-16 code units, trimmed, no control or format character (src/runs.ts, labelProblem). */
  label: string;
  workbook: { inputs: readonly string[]; outputs: readonly string[] };
}

/** One call to one service with one set of inputs. */
export interface RunDeclaration {
  /** A declared service. */
  service: string;
  /** Shown in the admin: 1 to 60 UTF-16 code units, trimmed, no control or format character (src/runs.ts, labelProblem). */
  label: string;
}

export interface OperationDeclaration2 {
  /** The runs, in declared order. 1 to 4. */
  runs: Record<string, RunDeclaration>;
  /** JSON Schema of the request body. */
  requestSchema: Record<string, unknown>;
  /** JSON Schema of the model shape returns. */
  modelSchema: Record<string, unknown>;
  /** Every field name the request may carry; a request source must be one. */
  requestFields: readonly string[];
}

/** The default export of products/<key>/product.ts for runtime contract 2:
 *  each operation makes several runs against declared services. */
export interface ProductDefinition2 {
  runtimeContract: 2;
  clientKey: string;
  productKey: string;
  contractVersion: string;
  /** The services, in declared order. 1 to 4; each used by a run. */
  services: Record<string, ServiceDeclaration>;
  operations: Record<string, OperationDeclaration2>;
  /** Documents built from documents/<name>/. May be empty. */
  documents: Record<string, DocumentDeclaration>;
  constants: readonly ConstantDeclaration[];
  derivations: readonly DerivationDeclaration[];
}

export type AnyProductDefinition = ProductDefinition | ProductDefinition2;

/* ---------- response.ts: the JSON answer's two optional tables ---------- */

/** outputNames in products/<key>/response.ts for runtime contract 1: a
 *  Coherent output name ("Ledger") or column ("Ledger.CV") to the name the
 *  JSON answer uses. Rename only. {} for no renames (src/output-names.ts). */
export type OutputNames = Readonly<Record<string, string>>;

/** outputNames for runtime contract 2: one OutputNames per service, by
 *  service name; services without renames left out. */
export type OutputNames2 = Readonly<Record<string, OutputNames>>;

/** responseData in products/<key>/response.ts, the same for runtime
 *  contracts 1 and 2: a name in illustrata.data to a path into the model
 *  ("summary.issueAge.value"). Only listed values are returned; {}
 *  returns none (src/response-data.ts). */
export type ResponseData = Readonly<Record<string, string>>;
