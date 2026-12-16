/* Building a release folder.

   A release is one folder, dist/releases/<definitionKey>/<releaseId>/.
   definitionKey is <clientKey>--<productKey>, or, for a build of a release
   channel, <clientKey>--<channel>--<productKey> (src/channels.ts); it is in
   contract.json, so a channel's release ID differs from main's.

   release.json     written last; see writeReleaseJson for the key order
   logic.mjs        prepare and shape for every operation, bundled into one
                    ES module with no imports
   contract.json    the request and model JSON Schemas for each operation,
                    and the documents, constants and derivations, so that
                    they are part of the release ID (release.json repeats
                    them, and must agree with contract.json on every field
                    both carry)
   documents/<name>/...
                    each declared document's folder (Typst sources, fonts,
                    images); may be absent while a product has no pages
   fixtures/<case>.json, fixtures/<case>.model.json
                    the saved cases and their approved models
   review.json      only for a product with review.ts: the PDF design
                    review's inputs, base cases and placeholder rules
                    (src/review.ts). Build-time data, never in logic.mjs
   assets/build-source.json
                    only in a Dev build (src/channels.ts): exactly
                    {"version":1,"ref":"refs/heads/<branch>"} and a line
                    break, so each branch's build has its own release ID and
                    the same branch built again keeps it. Only the branch:
                    never a commit, a time or a run. The portal's logic
                    runtime reads logic.mjs and the document's folder, its
                    renderer only that folder, its replay fixtures/, and its
                    design review review.json, so nothing reads this file
                    but people

   A product's response.ts holds two optional tables for the JSON answer.
   outputNames renames Coherent's outputs (src/output-names.ts) and is
   written next to workbook. responseData lists the model values the answer
   returns (src/response-data.ts) and is written on each operation, last.
   Both go into release.json and contract.json; an empty table writes
   nothing.

   A product declares its runtime contract in product.ts
   (runtimeContract; 1 when left out). Contract 1 builds release.json
   schemaVersion 1, one workbook per operation. Contract 2 builds
   schemaVersion 2: declared services, and per operation the runs made
   against them (src/runs.ts).

   The file list and release ID use the client SDK's method
   (lib/release.mjs there, describeFiles and releaseIdFor): each file is
   { path, sha256, size, contentType }, sorted by path in code-point order,
   and the release ID is the hex SHA-256 of JSON.stringify(files). */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { build, version as esbuildVersion } from "esbuild";
import ts from "typescript";
import { bundledFileProblems, kitImports, labelKitModules } from "./bundle.ts";
import { checkChannel, checkDevRef, DEV_CHANNEL, devBranchProblem, definitionKeyChannel, definitionKeyFor, KNOWN_CHANNELS } from "./channels.ts";
import { checkDeclarations, checkDeclaredSources, documentKeyProblems, findUnsourced, type CheckProblem } from "./checks.ts";
import { goldenPath, jsonText, listCases, loadCase, loadCase2, loadPreparedOn, readGolden, runDesignCase, runSavedCase } from "./fixtures.ts";
import { fontCodePoints } from "./fonts.ts";
import { loadResponseExports, outputNamesFor, RESPONSE_FILE, writtenTableProblems, type OutputNamesByWorkbook, type OutputNameTable } from "./output-names.ts";
import { responseDataFor, writtenResponseDataProblems, type ResponseDataTable } from "./response-data.ts";
import { NAME, orderProblems, own, runOrderOf, runOutputs, runtimeContractOf, serviceOrderOf, servicesAndRunsProblems, unknownKeyProblems } from "./runs.ts";
import { BLANK_DISPLAY, type Num } from "./num.ts";
import { fencedBundleInputs, importFenceProblems } from "./import-fence.ts";
import { productPath, productsFolderOf, repoLayout } from "./layout.ts";
import { ESBUILD_VERSION } from "./package.ts";
import { caseFor } from "./placeholders.ts";
import { fillRevealedSamples, inputShown, loadReviewExport, REVIEW_FILE, REVIEW_JSON, reviewJson, reviewProblems, type ReviewFileV1, type ReviewTarget } from "./review.ts";
import { validateSchema } from "./schema.ts";
import type { AnyLogic, AnyProductDefinition, Model, ProductDefinition, ProductDefinition2 } from "./types.ts";
import { isObject } from "./json.ts";

/** The runtime contracts the kit builds, and the release.json schemaVersion
 *  each gives: they are always equal. */
export const RUNTIME_CONTRACTS = [1, 2] as const;

/* ---------- files ---------- */

const CONTENT_TYPES: Record<string, string> = {
  ".json": "application/json",
  ".mjs": "text/javascript",
  ".typ": "text/plain",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

export const RELEASE_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

export function contentTypeFor(path: string): string {
  const ext = /\.[^./]+$/.exec(path)?.[0].toLowerCase() ?? "";
  const type = CONTENT_TYPES[ext];
  if (!type) throw new Error(`${path}: files ending "${ext || "(none)"}" are not allowed in a release`);
  return type;
}

export interface FileEntry {
  path: string;
  sha256: string;
  size: number;
  contentType: string;
}

export const sha256Hex = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

/** A Dev build's branch identity file (the header above). */
export const BUILD_SOURCE_PATH = "assets/build-source.json";

/** The bytes of BUILD_SOURCE_PATH for a Dev ref: the JSON text, keys in
 *  this order, and one line break. */
export function buildSourceText(ref: string): string {
  return `${JSON.stringify({ version: 1, ref: checkDevRef(ref) })}\n`;
}

/** Parts of a release file path that would read as a channel's name inside
 *  the definitions bucket, which matches channel names by pattern. A new
 *  Dev release may not have them; other builds are not checked. */
export const channelPathParts = (): string[] => KNOWN_CHANNELS.map((c) => `--${c}--`);

/** The paths of a new release that hold a channel name part. */
export function channelPathProblems(paths: readonly string[]): string[] {
  const parts = channelPathParts();
  return paths.filter((p) => parts.some((part) => p.includes(part))).map((p) => `${p}: a release file's path may not hold ${parts.join(" or ")}; rename it`);
}

/** The release's file list, sorted by path in code-point order. */
export function describeFiles(entries: { path: string; bytes: Uint8Array }[]): FileEntry[] {
  return entries
    .map(({ path, bytes }) => {
      if (!RELEASE_PATH.test(path) || path.split("/").some((part) => part === ".." || part === ".") || path === "release.json") {
        throw new Error(`Invalid release path: ${path}`);
      }
      // Key order is part of the release ID: path, sha256, size, contentType.
      return { path, sha256: sha256Hex(bytes), size: bytes.length, contentType: contentTypeFor(path) };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function releaseIdFor(files: FileEntry[]): string {
  if (new Set(files.map((f) => f.path)).size !== files.length) throw new Error("Duplicate release path");
  return sha256Hex(JSON.stringify(files));
}

/* ---------- the product ---------- */

/** products/<key>/, or <productsFolder>/<key>/ when package.json names
 *  another folder (src/layout.ts). */
export const productDirFor = (repoRoot: string, productKey: string) => join(repoRoot, productsFolderOf(repoRoot), productKey);

export async function loadProduct(repoRoot: string, productKey: string): Promise<AnyProductDefinition> {
  const mod = (await import(pathToFileURL(join(productDirFor(repoRoot, productKey), "product.ts")).href)) as { default: AnyProductDefinition };
  const product = mod.default;
  if (product.productKey !== productKey) throw new Error(`${productPath(repoRoot, productKey)}/product.ts declares productKey "${product.productKey}"`);
  return product;
}

/** The product's logic, from its TypeScript source (for tests and approval). */
export async function loadSourceLogic(repoRoot: string, productKey: string): Promise<AnyLogic> {
  const mod = (await import(pathToFileURL(join(productDirFor(repoRoot, productKey), "logic.ts")).href)) as { default: AnyLogic };
  return mod.default;
}

/** The product's definition key: <clientKey>--<productKey>, or with a
 *  release channel <clientKey>--<channel>--<productKey>. */
export const definitionKeyOf = (p: Pick<AnyProductDefinition, "clientKey" | "productKey">, channel: string | null = null) => definitionKeyFor(p.clientKey, p.productKey, channel);

const KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function checkProduct(product: AnyProductDefinition): string[] {
  const out: string[] = [];
  const declared = (product as { runtimeContract?: unknown }).runtimeContract;
  if (declared !== undefined && declared !== 1 && declared !== 2) {
    return [`runtimeContract ${JSON.stringify(declared)} must be 1 or 2 (or left out, for 1)`];
  }
  if (!KEY.test(product.clientKey)) out.push(`clientKey "${product.clientKey}" must be lower-case words joined by single hyphens`);
  if (!KEY.test(product.productKey)) out.push(`productKey "${product.productKey}" must be lower-case words joined by single hyphens`);
  if (!/^\d+\.\d+$/.test(product.contractVersion)) out.push(`contractVersion "${product.contractVersion}" must look like 1.0`);
  if (Object.keys(product.operations).length === 0) out.push("a product needs at least one operation");
  for (const name of Object.keys(product.operations)) {
    if (!NAME.test(name)) out.push(`operation name "${name}" must match ^[a-z][A-Za-z0-9]*$`);
  }
  if (runtimeContractOf(product) === 2) {
    for (const [name, op] of Object.entries(product.operations)) {
      if (Object.hasOwn(op, "workbook")) out.push(`operation ${name}: a contract 2 operation declares runs, not workbook; the workbook lists belong to its services`);
      else out.push(...unknownKeyProblems(`operation ${name}`, op as unknown as Record<string, unknown>, ["runs", "requestSchema", "modelSchema", "requestFields"]));
    }
    out.push(...servicesAndRunsProblems((product as ProductDefinition2).services, product.operations));
  } else {
    if (Object.hasOwn(product, "services")) out.push("services are only for runtimeContract 2; a contract 1 product declares a workbook per operation");
    for (const [name, op] of Object.entries((product as ProductDefinition).operations)) {
      if (Object.hasOwn(op, "runs")) out.push(`operation ${name}: runs are only for runtimeContract 2`);
      for (const key of ["outputNames", "responseData"]) {
        if (Object.hasOwn(op, key)) out.push(`operation ${name}: ${key} belongs in response.ts, not product.ts`);
      }
      if (!op.workbook) {
        out.push(`operation ${name}: needs workbook inputs and outputs`);
        continue;
      }
      for (const list of ["inputs", "outputs"] as const) {
        const names = op.workbook[list];
        if (names.length === 0) out.push(`operation ${name}: workbook ${list} must not be empty`);
        if (new Set(names).size !== names.length) out.push(`operation ${name}: workbook ${list} has a name twice`);
      }
    }
  }
  for (const [name, doc] of Object.entries(product.documents)) {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) out.push(`document name "${name}" must match ^[a-z][a-z0-9-]*$`);
    if (doc.engine !== "typst") out.push(`document ${name}: engine must be "typst"`);
  }
  out.push(...checkDeclarations(product).map((p) => `${p.path}: ${p.message}`));
  return out;
}

/* ---------- logic.mjs ---------- */

/** Text files whose bytes go into a release, or into logic.mjs, must use LF
 *  line endings: a checkout that turned them into CRLF would otherwise build
 *  a different release ID from the same commit. .gitattributes keeps them LF;
 *  this refuses any that are not. */
const LF_ONLY = /\.(json|mjs|ts|typ)$/;

export function carriageReturnProblems(files: { path: string; bytes: Uint8Array }[]): string[] {
  return files.filter((f) => LF_ONLY.test(f.path) && f.bytes.includes(0x0d)).map((f) => `${f.path}: has a carriage return (CR); use LF line endings`);
}

/** The bundled input (a path relative to repoRoot, as esbuild's metafile
 *  gives it) that is the product's response.ts (or `file`, another
 *  build-time file such as review.ts), or null. A case-insensitive
 *  file system (macOS, Windows) resolves "./Response.ts" to response.ts and
 *  esbuild keeps the spelling of the import, so the comparison ignores case,
 *  and a link to the file is caught by comparing real paths. */
export function responseFileReached(repoRoot: string, productDir: string, inputs: readonly string[], file: string = RESPONSE_FILE): string | null {
  const responseAbs = join(productDir, file);
  const wanted = relative(repoRoot, responseAbs).split(sep).join("/").toLowerCase();
  const real = (path: string): string | null => {
    try {
      return realpathSync.native(path);
    } catch {
      return null;
    }
  };
  const responseReal = real(responseAbs);
  for (const input of inputs) {
    if (input.toLowerCase() === wanted) return input;
    if (responseReal === null) continue;
    const inputReal = real(join(repoRoot, input));
    if (inputReal !== null && inputReal.toLowerCase() === responseReal.toLowerCase()) return input;
  }
  return null;
}

/** Bundles products/<key>/logic.ts (<productsFolder>/<key>/logic.ts) into
 *  one ES module. Nothing is external.
 *  The repository root (two levels above productDir, as a real path) is
 *  esbuild's working directory, so the module comments it writes, and the
 *  release ID, do not depend on the directory the build was started from;
 *  the kit's own modules are labelled the same wherever it is installed
 *  (src/bundle.ts). Refuses a bundled source file with a carriage return, a
 *  bundle that includes the product's response.ts or review.ts, and any
 *  file that is neither the repository's nor the kit's num or design. With
 *  the import fence on (src/layout.ts), also any repository file outside
 *  the product's folder and the contracts folder. */
export async function bundleLogic(productDirGiven: string): Promise<string> {
  // esbuild's version decides bytes of logic.mjs, and so the release ID. An
  // npm "overrides" entry in the repository could replace it.
  if (esbuildVersion !== ESBUILD_VERSION) throw new Error(`The kit needs esbuild ${ESBUILD_VERSION} and got ${esbuildVersion}; another version can change every release ID. Remove whatever replaces it (package.json "overrides") and run npm ci.`);
  const repoRoot = realpathSync.native(resolve(productDirGiven, "..", ".."));
  const layout = repoLayout(repoRoot);
  const productDir = join(repoRoot, layout.productsFolder, basename(resolve(productDirGiven)));
  const result = await build({
    absWorkingDir: repoRoot,
    metafile: true,
    entryPoints: [join(productDir, "logic.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    charset: "utf8",
    legalComments: "none",
    sourcemap: false,
    minify: false,
    treeShaking: true,
    logLevel: "silent",
    plugins: [kitImports],
  });
  const file = result.outputFiles[0];
  if (!file || result.outputFiles.length !== 1) throw new Error("esbuild did not produce exactly one file");
  // response.ts is build-time data (src/output-names.ts,
  // src/response-data.ts): the mapping code must not reach it, so neither
  // table can ever feed a value.
  const responsePath = relative(repoRoot, join(productDir, RESPONSE_FILE)).split(sep).join("/");
  const reached = responseFileReached(repoRoot, productDir, Object.keys(result.metafile.inputs));
  if (reached !== null) {
    throw new Error(
      `${responsePath} is build-time data for the JSON answer (names and returned values); logic.ts and what it imports (data.ts, cv-outputs.ts, ...) must not import it` +
        (reached === responsePath ? "" : ` (reached as ${reached})`),
    );
  }
  // review.ts is build-time data too (src/review.ts): the design review's
  // inputs and placeholder rules, never a value of the model.
  const reviewPath = relative(repoRoot, join(productDir, REVIEW_FILE)).split(sep).join("/");
  const reviewReached = responseFileReached(repoRoot, productDir, Object.keys(result.metafile.inputs), REVIEW_FILE);
  if (reviewReached !== null) {
    throw new Error(
      `${reviewPath} is build-time data for the PDF design review (inputs, base cases, placeholder rules); logic.ts and what it imports must not import it` +
        (reviewReached === reviewPath ? "" : ` (reached as ${reviewReached})`),
    );
  }
  const foreign = bundledFileProblems(repoRoot, result.metafile);
  if (foreign.length) throw new Error(`${layout.productsFolder}/${basename(productDir)}/logic.ts reaches files that may not go into logic.mjs:\n${foreign.join("\n")}`);
  if (layout.importFence) {
    const fenced = fencedBundleInputs(repoRoot, productDir, layout, Object.keys(result.metafile.inputs));
    if (fenced.length) throw new Error(`${layout.productsFolder}/${basename(productDir)}/logic.ts reaches files outside the product's folder${layout.contractsFolder ? ` and ${layout.contractsFolder}/` : ""} (the import fence, package.json's illustrata.importFence):\n${fenced.join("\n")}`);
  }
  const sources = Object.keys(result.metafile.inputs).map((path) => ({ path, bytes: readFileSync(resolve(repoRoot, path)) }));
  const crlf = carriageReturnProblems(sources);
  if (crlf.length) throw new Error(`Bundled sources with CRLF line endings:\n${crlf.join("\n")}`);
  return labelKitModules(repoRoot, file.text, result.metafile);
}

/* The scanner below is a guard for honest authors: it catches the usual ways
   of reaching the clock, the network, files, locale data or generated code
   by mistake. It is not a security boundary. JavaScript offers too many
   indirect routes to rule them all out by reading the code; the portal's
   logic runtime is what isolates the code. The lists are Maps, so a name
   such as "toString" is never found on Object.prototype. */

/** Globals the mapping code may not touch, and why. */
const FORBIDDEN_GLOBALS = new Map<string, string>(Object.entries({
  Date: "the clock",
  performance: "the clock",
  setTimeout: "timers",
  setInterval: "timers",
  setImmediate: "timers",
  clearTimeout: "timers",
  clearInterval: "timers",
  clearImmediate: "timers",
  queueMicrotask: "timers",
  process: "process",
  fetch: "the network",
  XMLHttpRequest: "the network",
  WebSocket: "the network",
  EventSource: "the network",
  navigator: "the network",
  require: "loading modules or files",
  module: "loading modules or files",
  exports: "loading modules or files",
  __dirname: "the file system",
  __filename: "the file system",
  Buffer: "Node.js built-ins",
  globalThis: "reaching globals indirectly",
  global: "reaching globals indirectly",
  self: "reaching globals indirectly",
  window: "reaching globals indirectly",
  eval: "running generated code",
  Function: "running generated code",
  WebAssembly: "running generated code",
  Intl: "locale data that differs between Node.js builds",
  crypto: "randomness",
  Deno: "a runtime's own API",
  Bun: "a runtime's own API",
  Reflect: "reaching properties indirectly",
  Proxy: "reaching properties indirectly",
}));

/** Property accesses the mapping code may not make. */
const FORBIDDEN_MEMBERS = new Map<string, string>([["Math.random", "randomness"]]);
/** Property names refused on any object: those that reach code-running
 *  constructors, and the locale methods (ICU data, as Intl). */
const FORBIDDEN_PROPERTY_NAMES = new Map<string, string>([
  ["constructor", "reaching the Function constructor"],
  ["__proto__", "reaching prototypes"],
  ["localeCompare", "locale data that differs between Node.js builds"],
  ["toLocaleString", "locale data that differs between Node.js builds"],
  ["toLocaleUpperCase", "locale data that differs between Node.js builds"],
  ["toLocaleLowerCase", "locale data that differs between Node.js builds"],
  ["toLocaleDateString", "locale data that differs between Node.js builds"],
  ["toLocaleTimeString", "locale data that differs between Node.js builds"],
]);

/** The text of a string built only from literals ("a", `a`, "a" + "b",
 *  parenthesised), else null. */
function literalText(node: ts.Expression): string | null {
  if (ts.isParenthesizedExpression(node)) return literalText(node.expression);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = literalText(node.left);
    const right = literalText(node.right);
    return left === null || right === null ? null : left + right;
  }
  return null;
}

/** A function, arrow function or class written in place, parenthesised or not. */
function isFunctionValue(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node)) return isFunctionValue(node.expression);
  return ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isClassExpression(node);
}

function isPropertyNamePosition(node: ts.Identifier): boolean {
  const p = node.parent;
  if (!p) return false;
  if (ts.isPropertyAccessExpression(p) && p.name === node) return true;
  if ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isPropertyDeclaration(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p)) && p.name === node) return true;
  if (ts.isBindingElement(p) && p.propertyName === node) return true;
  if (ts.isPropertySignature(p) && p.name === node) return true;
  return false;
}

/** Problems that make a bundled logic.mjs unacceptable: any import (static,
 *  dynamic, require, import.meta) and any use of the clock, timers, process,
 *  the network, the file system, locale data or generated code. A guard for
 *  honest authors, not a security boundary (see above). */
export function scanLogicCode(code: string): CheckProblem[] {
  const problems: CheckProblem[] = [];
  const sf = ts.createSourceFile("logic.mjs", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const parseErrors = (sf as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
  for (const d of parseErrors) problems.push({ path: "logic.mjs", message: `does not parse: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}` });
  const where = (node: ts.Node) => {
    const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    return `logic.mjs:${line + 1}:${character + 1}`;
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node)) {
      problems.push({ path: where(node), message: "has an import" });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      problems.push({ path: where(node), message: "re-exports from another module" });
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      problems.push({ path: where(node), message: "has a dynamic import()" });
    } else if (ts.isMetaProperty(node)) {
      problems.push({ path: where(node), message: `uses ${node.getText(sf)}` });
    } else if (ts.isPropertyAccessExpression(node)) {
      const text = `${node.expression.getText(sf)}.${node.name.text}`;
      const why = FORBIDDEN_MEMBERS.get(text) ?? FORBIDDEN_PROPERTY_NAMES.get(node.name.text);
      if (why) problems.push({ path: where(node), message: `uses ${text} (${why})` });
    } else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
      const why = FORBIDDEN_PROPERTY_NAMES.get(node.argumentExpression.text);
      if (why) problems.push({ path: where(node), message: `uses ["${node.argumentExpression.text}"] (${why})` });
    } else if (ts.isElementAccessExpression(node) && isFunctionValue(node.expression) && !ts.isNumericLiteral(node.argumentExpression)) {
      problems.push({ path: where(node), message: "reads a computed property of a function (reaching the Function constructor)" });
    } else if (ts.isIdentifier(node) && FORBIDDEN_GLOBALS.has(node.text) && !isPropertyNamePosition(node)) {
      problems.push({ path: where(node), message: `uses ${node.text} (${FORBIDDEN_GLOBALS.get(node.text)})` });
    }
    // A forbidden property name written as text, or put together from
    // literals ("constr" + "uctor"), for use as a computed key.
    if (ts.isStringLiteralLike(node) || (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)) {
      const parentIsConcat = ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind === ts.SyntaxKind.PlusToken && literalText(node.parent) !== null;
      const value = parentIsConcat ? null : literalText(node as ts.Expression);
      const why = value === null ? undefined : FORBIDDEN_PROPERTY_NAMES.get(value);
      const isDirectKey = ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node && ts.isStringLiteralLike(node);
      if (why && !isDirectKey) problems.push({ path: where(node), message: `has the text ${JSON.stringify(value)} (${why})` });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return problems;
}

/** Loads logic.mjs text as a module from a data: URL, as nothing else can be
 *  imported from there. */
export async function loadLogicFromCode(code: string): Promise<AnyLogic> {
  const url = `data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`;
  const mod = (await import(url)) as { default?: AnyLogic };
  if (!mod.default) throw new Error("logic.mjs has no default export");
  return mod.default;
}

export function checkLogicExports(logic: AnyLogic, product: AnyProductDefinition): string[] {
  const out: string[] = [];
  const contract = runtimeContractOf(product);
  if (logic.runtimeContract !== contract) out.push(`runtimeContract must be ${contract}, as product.ts declares (logic.ts says ${JSON.stringify(logic.runtimeContract)})`);
  if (logic.contractVersion !== product.contractVersion) out.push(`contractVersion "${logic.contractVersion}" differs from product.ts "${product.contractVersion}"`);
  const declared = Object.keys(product.operations).sort().join(",");
  const exported = Object.keys(logic.operations ?? {}).sort().join(",");
  if (declared !== exported) out.push(`operations exported (${exported}) differ from those declared (${declared})`);
  for (const [name, op] of Object.entries(logic.operations ?? {})) {
    if (typeof op?.prepare !== "function" || typeof op?.shape !== "function") out.push(`operation ${name} needs prepare and shape functions`);
  }
  return out;
}

/** The operation the saved cases run. Saved cases support one operation per
 *  product for now; a second operation needs the case files to name theirs. */
export function fixtureOperation(product: AnyProductDefinition): string {
  const names = Object.keys(product.operations);
  if (names.length !== 1 || !names[0]) throw new Error("Saved cases support products with exactly one operation");
  return names[0];
}

/* ---------- models ---------- */

/** Every problem the logic runtime and the backend would refuse a model for. */
export function checkModel(product: AnyProductDefinition, operation: string, model: unknown): CheckProblem[] {
  const op = own<{ requestFields: readonly string[] }>(product.operations, operation);
  if (!op) return [{ path: "$", message: `unknown operation ${operation}` }];
  const unsourced = [...findUnsourced(model), ...documentKeyProblems(model)];
  if (unsourced.length) return unsourced;
  const outputs =
    runtimeContractOf(product) === 2
      ? { runs: runOutputs((product as ProductDefinition2).services, (product as ProductDefinition2).operations[operation]!.runs) }
      : { outputs: (product as ProductDefinition).operations[operation]!.workbook.outputs };
  return checkDeclaredSources(model, {
    ...outputs,
    constants: product.constants.map((c) => c.name),
    derivations: product.derivations.map((d) => d.name),
    requestFields: op.requestFields,
  });
}

/* ---------- documents ---------- */

/** Every file under dir. Names starting with "." are skipped only when
 *  collecting document sources (skipDotfiles); a release folder check lists
 *  them, so a stray .DS_Store is reported. */
function walkFiles(dir: string, skipDotfiles = false): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (skipDotfiles && entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, skipDotfiles));
    else if (entry.isFile()) out.push(full);
    else throw new Error(`${full}: only plain files and folders may be in a release`);
  }
  return out;
}

/** Problems in a Typst source that the staging renderer refuses: package
 *  imports and today's date. */
export function scanTypst(path: string, text: string): string[] {
  const out: string[] = [];
  text.split("\n").forEach((line, i) => {
    if (/(^|[^\\])["']@[a-z0-9-]+\//i.test(line) && /\b(import|include)\b/.test(line)) out.push(`${path}:${i + 1}: imports a package`);
    if (/\bdatetime\s*\.\s*today\b/.test(line)) out.push(`${path}:${i + 1}: uses datetime.today()`);
  });
  return out;
}

/** The release files of every declared document. A documents/ folder that is
 *  not declared, or a declared document without its entry, fails. */
export function documentFiles(productDir: string, product: Pick<AnyProductDefinition, "documents">): { path: string; bytes: Uint8Array }[] {
  const root = join(productDir, "documents");
  const present = existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name) : [];
  for (const name of present) {
    if (!Object.hasOwn(product.documents, name)) throw new Error(`documents/${name}/ exists but product.ts does not declare a document "${name}"`);
  }
  const files: { path: string; bytes: Uint8Array }[] = [];
  const problems: string[] = [];
  for (const [name, doc] of Object.entries(product.documents)) {
    const dir = join(root, name);
    if (!existsSync(join(dir, doc.entry))) throw new Error(`document ${name}: entry documents/${name}/${doc.entry} does not exist`);
    for (const full of walkFiles(dir, true)) {
      const rel = relative(dir, full).split(sep).join("/");
      const path = `documents/${name}/${rel}`;
      const bytes = readFileSync(full);
      if (path.endsWith(".typ")) problems.push(...scanTypst(path, bytes.toString("utf8")));
      files.push({ path, bytes });
    }
  }
  if (problems.length) throw new Error(`Typst sources the renderer would refuse:\n${problems.join("\n")}`);
  return files;
}

/* ---------- contract.json and release.json ---------- */

/** documents, constants and derivations as release.json and contract.json
 *  both carry them. */
export function declaredParts(product: AnyProductDefinition): Pick<ReleaseManifest, "documents" | "constants" | "derivations"> {
  const documents: ReleaseManifest["documents"] = {};
  for (const [name, doc] of Object.entries(product.documents)) {
    documents[name] = { entry: `documents/${name}/${doc.entry}`, engine: doc.engine, engineVersion: doc.engineVersion };
  }
  return {
    documents,
    constants: product.constants.map((c) => ({ name: c.name, value: c.value, reason: c.reason })),
    derivations: product.derivations.map((d) => ({ name: d.name, rule: d.rule, reason: d.reason })),
  };
}

/** release.json "services" for a contract 2 product, in declared order,
 *  each with its outputNames when it has a non-empty table. */
export function manifestServices(product: ProductDefinition2, outputNames: OutputNamesByWorkbook = {}): ReleaseManifest2["services"] {
  const services: ReleaseManifest2["services"] = {};
  for (const [name, s] of Object.entries(product.services)) {
    services[name] = { label: s.label, workbook: { inputs: [...s.workbook.inputs], outputs: [...s.workbook.outputs] }, ...namesOf(outputNames, name) };
  }
  return services;
}

/** { outputNames } for one operation or service when its table is not
 *  empty, else nothing: an empty table writes nothing, so a product
 *  without renames builds the same release as before. */
function namesOf(outputNames: OutputNamesByWorkbook, key: string): { outputNames?: OutputNameTable } {
  const table = own(outputNames, key);
  return table && Object.keys(table).length > 0 ? { outputNames: { ...table } } : {};
}

/** { responseData } for an operation when the table is not empty, else
 *  nothing, so a product that returns no model values builds the same
 *  release as before. */
function dataOf(responseData: ResponseDataTable): { responseData?: ResponseDataTable } {
  return Object.keys(responseData).length > 0 ? { responseData: { ...responseData } } : {};
}

/** release.json "serviceOrder": the services in the order product.ts
 *  declares them. */
export const manifestServiceOrder = (product: ProductDefinition2): string[] => serviceOrderOf(product.services);

/** release.json "runs" of a contract 2 operation, in declared order. */
function manifestRuns(runs: ProductDefinition2["operations"][string]["runs"]): Record<string, { service: string; label: string }> {
  const out: Record<string, { service: string; label: string }> = {};
  for (const [name, r] of Object.entries(runs)) out[name] = { service: r.service, label: r.label };
  return out;
}

/** contract.json. It also carries documents, constants and derivations
 *  (docs/FORMAT.md, "The folder"): they live in release.json too, but release.json
 *  is not hashed into the release ID, so without this a change to any of
 *  them alone would build the same release ID. For contract 2 it carries
 *  the services (labels and workbook lists) and each operation's runs for
 *  the same reason. outputNames (response.ts) goes next to workbook, as in
 *  release.json: on the operation for contract 1, on the service for 2.
 *  responseData (response.ts) goes on each operation after workbook and
 *  outputNames (contract 1) or runs and runOrder (contract 2), before
 *  request and model. */
export function contractJson(product: AnyProductDefinition, outputNames: OutputNamesByWorkbook = {}, responseData: ResponseDataTable = {}, channel: string | null = null): Record<string, unknown> {
  if (runtimeContractOf(product) === 2) {
    const p = product as ProductDefinition2;
    const operations: Record<string, unknown> = {};
    for (const [name, op] of Object.entries(p.operations)) {
      operations[name] = { runs: manifestRuns(op.runs), runOrder: runOrderOf(op.runs), ...dataOf(responseData), request: op.requestSchema, model: op.modelSchema };
    }
    return {
      schemaVersion: 2,
      definitionKey: definitionKeyOf(p, channel),
      contractVersion: p.contractVersion,
      services: manifestServices(p, outputNames),
      serviceOrder: manifestServiceOrder(p),
      operations,
      ...declaredParts(p),
    };
  }
  product = product as ProductDefinition;
  const operations: Record<string, unknown> = {};
  for (const [name, op] of Object.entries(product.operations)) {
    operations[name] = {
      workbook: { inputs: [...op.workbook.inputs], outputs: [...op.workbook.outputs] },
      ...namesOf(outputNames, name),
      ...dataOf(responseData),
      request: op.requestSchema,
      model: op.modelSchema,
    };
  }
  return {
    schemaVersion: 1,
    definitionKey: definitionKeyOf(product, channel),
    contractVersion: product.contractVersion,
    operations,
    ...declaredParts(product),
  };
}

/** The fields contract.json must carry that release.json also has. */
const SHARED_FIELDS = ["definitionKey", "contractVersion", "operations", "documents", "constants", "derivations"] as const;

/** Where release.json and contract.json disagree. contract.json must carry
 *  every field release.json declares that both describe: schemaVersion,
 *  definitionKey, contractVersion, documents, constants, derivations, the
 *  services and serviceOrder (contract 2), and for every operation each of
 *  its release.json fields (workbook for contract 1, runs and runOrder for
 *  contract 2) plus request and model. Each is compared without regard to
 *  object key order. The two files' schemaVersion must be equal. */
export function declarationMismatches(release: object, contract: unknown): string[] {
  const r = release as Record<string, unknown>;
  const c = isObject(contract) ? contract : {};
  const out: string[] = [];
  // Objects are compared without regard to key order (a manifest read back
  // need not keep it); lists, including serviceOrder and runOrder, in order.
  const same = (a: unknown, b: unknown) => keyOrderFree(a) === keyOrderFree(b);
  for (const k of ["schemaVersion", ...SHARED_FIELDS]) if (!Object.hasOwn(c, k)) out.push(`contract.json has no ${k}`);
  for (const k of ["services", "serviceOrder"]) {
    if (Object.hasOwn(r, k) && !Object.hasOwn(c, k)) out.push(`contract.json has no ${k}`);
    if (!Object.hasOwn(r, k) && Object.hasOwn(c, k)) out.push(`contract.json has ${k} and release.json does not`);
  }
  for (const k of Object.keys(r)) {
    if (!Object.hasOwn(c, k)) continue;
    if (k === "operations") {
      const ro = isObject(r[k]) ? r[k] : {};
      const co = isObject(c[k]) ? c[k] : {};
      if (!same(Object.keys(ro).sort(), Object.keys(co).sort())) {
        out.push("release.json and contract.json differ in operations: not the same operations");
        continue;
      }
      for (const name of Object.keys(ro)) {
        const a = isObject(ro[name]) ? ro[name] : {};
        const b = isObject(co[name]) ? co[name] : {};
        for (const field of ["request", "model"]) if (!Object.hasOwn(b, field)) out.push(`contract.json has no operations.${name}.${field}`);
        // contract.json's operations also carry request and model, so only
        // the response.ts tables are checked the other way round.
        for (const field of ["outputNames", "responseData"]) {
          if (Object.hasOwn(b, field) && !Object.hasOwn(a, field)) out.push(`contract.json has operations.${name}.${field} and release.json does not`);
        }
        for (const field of Object.keys(a)) {
          if (!Object.hasOwn(b, field)) out.push(`contract.json has no operations.${name}.${field}`);
          else if (!same(a[field], b[field])) out.push(`release.json and contract.json differ in operations.${name}.${field}`);
        }
      }
    } else if (!same(r[k], c[k])) {
      out.push(`release.json and contract.json differ in ${k}`);
    }
  }
  return out;
}

/** JSON text of a value with every object's keys sorted, so two values
 *  that differ only in key order give the same text. */
function keyOrderFree(v: unknown): string {
  const sort = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(sort) : isObject(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort(x[k])])) : x;
  return JSON.stringify(sort(v)) ?? "undefined";
}

export interface BuildInfo {
  number: number;
  runId: string;
  builtAt: string;
  summary: string;
}

/** release.json "source": where a Dev build was published from. The
 *  portal's form (its release-names module, ReleaseSource): every key, in
 *  this order. Written only for a Dev build, only in GitHub Actions, and
 *  in no hashed file; the branch is also in BUILD_SOURCE_PATH, which is. */
export interface ReleaseSource {
  channel: string;
  ref: string;
  repositoryId: number;
  runId: string;
  runAttempt: number;
}
export const SOURCE_KEYS = ["channel", "ref", "repositoryId", "runId", "runAttempt"] as const;

/** Problems with a release.json source: the portal's checks, for a Dev
 *  name only (the kit writes source for no other): every key and no other,
 *  channel "dev", a ref the Dev rule accepts, a positive whole repository
 *  ID, a run ID equal to build.runId when there is a build, and a run
 *  attempt from 1 to 1000. */
export function sourceProblems(source: unknown, channel: string | null, buildRunId: string | undefined): string[] {
  if (channel !== DEV_CHANNEL) return ["release.json: source is written only for a Dev build"];
  if (!isObject(source)) return ["release.json: source must be an object"];
  const keys = Object.keys(source);
  if (keys.join(",") !== SOURCE_KEYS.join(",")) return [`release.json: source must have exactly ${SOURCE_KEYS.join(", ")}, in that order`];
  const out: string[] = [];
  if (source.channel !== DEV_CHANNEL) out.push(`release.json: source.channel must be "${DEV_CHANNEL}"`);
  const ref = typeof source.ref === "string" ? source.ref : "";
  const refProblem = devBranchProblem(ref);
  if (refProblem) out.push(`release.json: source.ref: ${refProblem}`);
  if (typeof source.repositoryId !== "number" || !Number.isSafeInteger(source.repositoryId) || source.repositoryId < 1) out.push("release.json: source.repositoryId must be a positive whole number");
  if (typeof source.runId !== "string" || !/^[1-9][0-9]{0,19}$/.test(source.runId)) out.push("release.json: source.runId must be a GitHub run ID (decimal digits)");
  else if (buildRunId !== undefined && source.runId !== buildRunId) out.push("release.json: source.runId must equal build.runId");
  if (typeof source.runAttempt !== "number" || !Number.isSafeInteger(source.runAttempt) || source.runAttempt < 1 || source.runAttempt > 1000) out.push("release.json: source.runAttempt must be a whole number from 1 to 1000");
  return out;
}

/** release.json, schemaVersion 1: one workbook per operation. */
export interface ReleaseManifest1 {
  schemaVersion: 1;
  kind: "product-definition";
  definitionKey: string;
  clientKey: string;
  productKey: string;
  contractVersion: string;
  runtime: { contract: 1 };
  /** outputNames only when response.ts renames something (src/output-names.ts);
   *  responseData only when it lists model values to return (src/response-data.ts). */
  operations: Record<string, { workbook: { inputs: string[]; outputs: string[] }; outputNames?: Record<string, string>; responseData?: Record<string, string> }>;
  documents: Record<string, { entry: string; engine: string; engineVersion: string }>;
  constants: { name: string; value: unknown; reason: string }[];
  derivations: { name: string; rule: string; reason: string }[];
  sourceRepository: string;
  sourceCommit: string | null;
  files: FileEntry[];
  releaseId: string;
  build?: BuildInfo;
  /** Dev builds in GitHub Actions only, after build. */
  source?: ReleaseSource;
}

/** release.json, schemaVersion 2: services, and runs per operation, with
 *  their declared order as lists. The keys are version 1's with services
 *  and serviceOrder after runtime. */
export interface ReleaseManifest2 extends Omit<ReleaseManifest1, "schemaVersion" | "runtime" | "operations"> {
  schemaVersion: 2;
  runtime: { contract: 2 };
  /** outputNames only when response.ts renames something for the service. */
  services: Record<string, { label: string; workbook: { inputs: string[]; outputs: string[] }; outputNames?: Record<string, string> }>;
  /** The services in declared order: exactly the keys of services. */
  serviceOrder: string[];
  /** Each operation's runs, and their declared order: exactly the keys of
   *  runs; responseData only when response.ts lists model values to return. */
  operations: Record<string, { runs: Record<string, { service: string; label: string }>; runOrder: string[]; responseData?: Record<string, string> }>;
}

export type ReleaseManifest = ReleaseManifest1 | ReleaseManifest2;

/** release.json's top-level keys, in order, for each schemaVersion
 *  ("build" may follow, only in CI).
 *
 *  Then, for a Dev build in CI only, "source": { "channel", "ref",
 *  "repositoryId", "runId", "runAttempt" } (ReleaseSource), last, after
 *  build. Like build it is in no hashed file, and a release.json already
 *  published is compared without it (checkExistingReleaseJson in
 *  src/publish.ts). Plain and preview channel builds write no source: their
 *  channel is read from definitionKey (src/channels.ts).
 *
 *  The portal refuses a key it does not know, at the top level and inside
 *  build and source. So nothing records yet which branch a main build's
 *  merge commit brought in (mergedBranchCommit in src/source.ts can find
 *  it): that needs the portal to accept the optional top-level key
 *  mergedFrom first. */
export const MANIFEST_KEYS_1 = [
  "schemaVersion", "kind", "definitionKey", "clientKey", "productKey", "contractVersion", "runtime", "operations",
  "documents", "constants", "derivations", "sourceRepository", "sourceCommit", "files", "releaseId",
] as const;
export const MANIFEST_KEYS_2 = [
  "schemaVersion", "kind", "definitionKey", "clientKey", "productKey", "contractVersion", "runtime", "services", "serviceOrder", "operations",
  "documents", "constants", "derivations", "sourceRepository", "sourceCommit", "files", "releaseId",
] as const;

/** A manifest workbook's output names, or none when it is malformed (that
 *  is reported elsewhere). */
const workbookOutputs = (workbook: unknown): string[] =>
  isObject(workbook) && Array.isArray(workbook.outputs) ? workbook.outputs.filter((o): o is string => typeof o === "string") : [];

/** The keys a schemaVersion 1 operation may have, in order. */
const OPERATION_KEYS_1 = ["workbook,outputNames,responseData", "workbook,outputNames", "workbook,responseData", "workbook"];

/** The rules on release.json that depend on its version: schemaVersion 1
 *  or 2; runtime.contract equal to it; services required for 2 and
 *  forbidden for 1; operations each exactly { workbook } (plus optional
 *  outputNames, then responseData, in that order) for 1 and exactly
 *  { runs, runOrder } (plus an optional responseData) for 2; for 2 the
 *  service and run rules (src/runs.ts), a service also allowing
 *  outputNames; every outputNames table's rules (src/output-names.ts); and
 *  every responseData table's rules (src/response-data.ts). Assumes only
 *  that the manifest is an object. */
export function manifestVersionProblems(manifest: unknown): string[] {
  const m = isObject(manifest) ? manifest : {};
  const version = m.schemaVersion;
  if (version !== 1 && version !== 2) return [`release.json: schemaVersion must be 1 or 2 (is ${JSON.stringify(version)})`];
  const out: string[] = [];
  const allowed = version === 1 ? MANIFEST_KEYS_1 : MANIFEST_KEYS_2;
  out.push(...unknownKeyProblems("release.json", m, [...allowed, "build", "source"]).filter((p) => version === 2 || !/"(services|serviceOrder)"$/.test(p)));
  for (const k of allowed) if (!Object.hasOwn(m, k) && k !== "services" && k !== "serviceOrder") out.push(`release.json is missing "${k}"`);
  if (Object.hasOwn(m, "source")) {
    const key = definitionKeyChannel(m.definitionKey, m.clientKey, m.productKey);
    const build = isObject(m.build) && typeof m.build.runId === "string" ? m.build.runId : undefined;
    out.push(...sourceProblems(m.source, "channel" in key ? key.channel : null, build));
  }
  const runtime = isObject(m.runtime) ? m.runtime : {};
  if (runtime.contract !== version) out.push(`release.json: schemaVersion ${version} requires runtime.contract ${version} (is ${JSON.stringify(runtime.contract)})`);
  const operations = isObject(m.operations) ? m.operations : {};
  if (version === 1) {
    for (const k of ["services", "serviceOrder"]) if (Object.hasOwn(m, k)) out.push(`release.json: ${k} is not allowed with schemaVersion 1`);
    for (const [name, op] of Object.entries(operations)) {
      const keys = isObject(op) ? Object.keys(op).join(",") : "";
      if (!isObject(op) || !OPERATION_KEYS_1.includes(keys)) {
        out.push(
          `release.json: operation ${name} must have exactly workbook, then outputNames when the release renames outputs, then responseData when it returns model values (schemaVersion 1)`,
        );
        continue;
      }
      if (isObject(op.workbook)) out.push(...unknownKeyProblems(`release.json: operation ${name}: workbook`, op.workbook, ["inputs", "outputs"]));
      if (Object.hasOwn(op, "outputNames")) out.push(...writtenTableProblems(`release.json: operation ${name}: outputNames`, op.outputNames, workbookOutputs(op.workbook)));
      if (Object.hasOwn(op, "responseData")) out.push(...writtenResponseDataProblems(`release.json: operation ${name}: responseData`, op.responseData));
    }
    return out;
  }
  if (!Object.hasOwn(m, "services")) out.push("release.json: schemaVersion 2 requires services");
  if (isObject(m.services)) out.push(...orderProblems("release.json: serviceOrder", m.serviceOrder, Object.keys(m.services)));
  for (const [name, op] of Object.entries(operations)) {
    const keys = isObject(op) ? Object.keys(op).join(",") : "";
    if (!isObject(op) || (keys !== "runs,runOrder" && keys !== "runs,runOrder,responseData")) {
      out.push(`release.json: operation ${name} must have exactly runs and runOrder, then responseData when the release returns model values (schemaVersion 2)`);
    }
    if (isObject(op) && isObject(op.runs)) out.push(...orderProblems(`release.json: operation ${name}: runOrder`, op.runOrder, Object.keys(op.runs)));
    if (isObject(op) && Object.hasOwn(op, "responseData")) out.push(...writtenResponseDataProblems(`release.json: operation ${name}: responseData`, op.responseData));
  }
  if (Object.hasOwn(m, "services")) out.push(...servicesAndRunsProblems(m.services, operations, true).map((p) => `release.json: ${p}`));
  if (isObject(m.services)) {
    for (const [name, s] of Object.entries(m.services)) {
      if (isObject(s) && Object.hasOwn(s, "outputNames")) out.push(...writtenTableProblems(`release.json: service ${name}: outputNames`, s.outputNames, workbookOutputs(s.workbook)));
    }
  }
  return out;
}

/** release.json with the key order docs/FORMAT.md fixes. */
export function releaseManifest(args: {
  product: AnyProductDefinition;
  files: FileEntry[];
  sourceRepository: string;
  sourceCommit: string | null;
  build?: BuildInfo;
  /** Dev builds in CI only (ReleaseSource). */
  source?: ReleaseSource;
  /** The release channel (src/channels.ts); plain names when null or left out. */
  channel?: string | null;
  /** The checked tables from response.ts (outputNamesFor); none when left out. */
  outputNames?: OutputNamesByWorkbook;
  /** The checked responseData from response.ts (responseDataFor); none when left out. */
  responseData?: ResponseDataTable;
}): ReleaseManifest {
  if (runtimeContractOf(args.product) === 2) return releaseManifest2({ ...args, product: args.product as ProductDefinition2 });
  const { files } = args;
  const product = args.product as ProductDefinition;
  const operations: ReleaseManifest1["operations"] = {};
  for (const [name, op] of Object.entries(product.operations)) {
    operations[name] = {
      workbook: { inputs: [...op.workbook.inputs], outputs: [...op.workbook.outputs] },
      ...namesOf(args.outputNames ?? {}, name),
      ...dataOf(args.responseData ?? {}),
    };
  }
  const { documents, constants, derivations } = declaredParts(product);
  const manifest: ReleaseManifest1 = {
    schemaVersion: 1,
    kind: "product-definition",
    definitionKey: definitionKeyOf(product, args.channel ?? null),
    clientKey: product.clientKey,
    productKey: product.productKey,
    contractVersion: product.contractVersion,
    runtime: { contract: 1 },
    operations,
    documents,
    constants,
    derivations,
    sourceRepository: args.sourceRepository,
    sourceCommit: args.sourceCommit,
    files: files.map((f) => ({ path: f.path, sha256: f.sha256, size: f.size, contentType: f.contentType })),
    releaseId: releaseIdFor(files),
  };
  if (args.build) {
    const b = args.build;
    manifest.build = { number: b.number, runId: b.runId, builtAt: b.builtAt, summary: b.summary };
  }
  if (args.source) manifest.source = copySource(args.source);
  return manifest;
}

function releaseManifest2(args: {
  product: ProductDefinition2;
  files: FileEntry[];
  sourceRepository: string;
  sourceCommit: string | null;
  build?: BuildInfo;
  source?: ReleaseSource;
  channel?: string | null;
  outputNames?: OutputNamesByWorkbook;
  responseData?: ResponseDataTable;
}): ReleaseManifest2 {
  const { product, files } = args;
  const operations: ReleaseManifest2["operations"] = {};
  for (const [name, op] of Object.entries(product.operations)) {
    operations[name] = { runs: manifestRuns(op.runs), runOrder: runOrderOf(op.runs), ...dataOf(args.responseData ?? {}) };
  }
  const { documents, constants, derivations } = declaredParts(product);
  const manifest: ReleaseManifest2 = {
    schemaVersion: 2,
    kind: "product-definition",
    definitionKey: definitionKeyOf(product, args.channel ?? null),
    clientKey: product.clientKey,
    productKey: product.productKey,
    contractVersion: product.contractVersion,
    runtime: { contract: 2 },
    services: manifestServices(product, args.outputNames),
    serviceOrder: manifestServiceOrder(product),
    operations,
    documents,
    constants,
    derivations,
    sourceRepository: args.sourceRepository,
    sourceCommit: args.sourceCommit,
    files: files.map((f) => ({ path: f.path, sha256: f.sha256, size: f.size, contentType: f.contentType })),
    releaseId: releaseIdFor(files),
  };
  if (args.build) {
    const b = args.build;
    manifest.build = { number: b.number, runId: b.runId, builtAt: b.builtAt, summary: b.summary };
  }
  if (args.source) manifest.source = copySource(args.source);
  return manifest;
}

/** A source object with its keys in the written order. */
const copySource = (s: ReleaseSource): ReleaseSource => ({ channel: s.channel, ref: s.ref, repositoryId: s.repositoryId, runId: s.runId, runAttempt: s.runAttempt });

/* ---------- the whole build ---------- */

export interface BuiltRelease {
  dir: string;
  manifest: ReleaseManifest;
  logicCode: string;
  /** Things the build accepted but the author should look at (the CLI
   *  prints them): today, a rename table whose saved cases look trimmed. */
  warnings: string[];
  /** The checked review definition (review.ts), or null when the product
   *  has none. */
  review: ReviewFileV1 | null;
  /** Each saved case's design-mode models, already checked (empty without
   *  review.ts): on its own answers, and on its base case's when that is
   *  another case (designModelsFor). The command line prints each and
   *  compares its element IDs with the real render's
   *  (src/design-check.ts). */
  designModels: DesignModel[];
}

export async function buildRelease(args: {
  repoRoot: string;
  productKey: string;
  /** Defaults to <repoRoot>/dist/releases */
  outRoot?: string;
  sourceRepository: string;
  sourceCommit: string | null;
  build?: BuildInfo;
  /** The release channel (src/channels.ts): its name goes into the
   *  definition key, and so into contract.json and the release ID. Plain
   *  names, as main publishes, when null or left out. */
  channel?: string | null;
  /** A Dev build's branch, refs/heads/<branch>: required for the Dev
   *  channel and refused for any other. It goes into BUILD_SOURCE_PATH. */
  ref?: string;
  /** A Dev build's release.json source (GitHub Actions only); its ref must
   *  be `ref`. */
  source?: ReleaseSource;
}): Promise<BuiltRelease> {
  const { repoRoot, productKey } = args;
  const channel = args.channel ?? null;
  if (channel !== null) checkChannel(channel);
  if (channel === DEV_CHANNEL) {
    if (args.ref === undefined) throw new Error("A Dev build needs its branch (refs/heads/<branch>)");
    checkDevRef(args.ref);
  } else if (args.ref !== undefined) throw new Error("Only a Dev build takes a branch");
  if (args.source !== undefined) {
    const problems = sourceProblems(args.source, channel, args.build?.runId);
    if (problems.length) throw new Error(problems.join("\n"));
    if (args.source.ref !== args.ref) throw new Error("release.json: source.ref must be the branch the release is built for");
  }
  const productDir = productDirFor(repoRoot, productKey);
  const where = productPath(repoRoot, productKey);
  const fence = await importFenceProblems(repoRoot, productKey);
  if (fence.length) throw new Error(`${where} imports from outside what the import fence allows (package.json's illustrata.importFence):\n${fence.join("\n")}`);
  const product = await loadProduct(repoRoot, productKey);
  const productProblems = checkProduct(product);
  if (productProblems.length) throw new Error(`${where}/product.ts:\n${productProblems.join("\n")}`);
  if (args.sourceCommit !== null && !/^[a-f0-9]{40}$/.test(args.sourceCommit)) throw new Error("sourceCommit must be 40 lower-case hex characters or null");

  // logic.mjs: bundle, scan, load and run every saved case through it.
  const logicCode = await bundleLogic(productDir);
  const scan = scanLogicCode(logicCode);
  if (scan.length) throw new Error(`logic.mjs breaks the mapping rules:\n${scan.map((p) => `${p.path}: ${p.message}`).join("\n")}`);
  const logic = await loadLogicFromCode(logicCode);
  const exportProblems = checkLogicExports(logic, product);
  if (exportProblems.length) throw new Error(`logic.mjs exports:\n${exportProblems.join("\n")}`);

  // response.ts: the optional rename table for the JSON answer, checked
  // against the declarations and the saved cases. Empty writes nothing.
  const responseExports = await loadResponseExports(productDir);
  const names = outputNamesFor(product, responseExports.outputNames, productDir);
  if (names.problems.length) throw new Error(`${where}/${RESPONSE_FILE} breaks the rename rules:\n${names.problems.join("\n")}`);
  const outputNames = names.tables;

  const files: { path: string; bytes: Uint8Array }[] = [{ path: "logic.mjs", bytes: Buffer.from(logicCode, "utf8") }];

  // Saved cases: every case must run through the bundled code to its approved model.
  const cases = listCases(productDir);
  const models: { name: string; model: Model }[] = [];
  if (cases.length) {
    const preparedOn = loadPreparedOn(productDir);
    const operation = fixtureOperation(product);
    for (const name of cases) {
      if (!existsSync(goldenPath(productDir, name))) throw new Error(`fixtures/${name}.model.json is missing: run npx --no-install illustrations approve-fixtures`);
      const model = runSavedCase(product, logic, operation, productDir, name, preparedOn);
      const problems = checkModel(product, operation, model);
      if (problems.length) throw new Error(`Case ${name}: ${problems.map((p) => `${p.path}: ${p.message}`).join("; ")}`);
      if (jsonText(model) !== jsonText(readGolden(productDir, name))) throw new Error(`Case ${name}: the bundled logic's model differs from fixtures/${name}.model.json`);
      models.push({ name, model });
      files.push({ path: `fixtures/${name}.json`, bytes: readFileSync(join(productDir, "fixtures", `${name}.json`)) });
      files.push({ path: `fixtures/${name}.model.json`, bytes: readFileSync(goldenPath(productDir, name)) });
    }
  }

  // response.ts: the optional list of model values the JSON answer
  // returns, every path checked against every saved case's model (the
  // portal answers 500 when one does not resolve). Empty writes nothing.
  const data = responseDataFor(product, responseExports.responseData, models, productsFolderOf(repoRoot));
  if (data.problems.length) throw new Error(`${where}/${RESPONSE_FILE} breaks the responseData rules:\n${data.problems.join("\n")}`);
  const responseData = data.table;
  files.push({ path: "contract.json", bytes: Buffer.from(jsonText(contractJson(product, outputNames, responseData, channel)), "utf8") });

  files.push(...documentFiles(productDir, product));

  // review.ts: the PDF design review's definition, checked against the
  // product and its saved cases, then design mode on every saved case.
  const reviewExport = await loadReviewExport(productDir);
  let review: ReviewFileV1 | null = null;
  const designModels: DesignModel[] = [];
  const reviewWarnings: string[] = [];
  if (reviewExport !== null) {
    const problems = reviewProblems(reviewExport, reviewTargetOf(product, cases));
    if (problems.length) throw new Error(`${where}/${REVIEW_FILE} breaks the review rules:\n${problems.join("\n")}`);
    review = reviewJson(reviewExport as ReviewFileV1);
    files.push({ path: REVIEW_JSON, bytes: Buffer.from(jsonText(review), "utf8") });
    const fonts = blankFontProblems(files, review.document);
    if (fonts.length) throw new Error(`${where}: design mode prints blanks as an em dash (U+2014), which the fonts must have:\n${fonts.join("\n")}`);
    const kept = keepColumnProblems(review, product, productDir, cases);
    if (kept.errors.length) throw new Error(`${where}/${REVIEW_FILE}: keepColumns names a column no saved case has:\n${kept.errors.join("\n")}`);
    reviewWarnings.push(...kept.warnings.map((w) => `${REVIEW_FILE}: ${w}`));
    const missing = baseFieldProblems(product, review, productDir);
    if (missing.length) throw new Error(`${where}/${REVIEW_FILE}: every review input must be in every base case's request, so the review tool starts from the saved values:\n${missing.join("\n")}`);
    designModels.push(...designModelsFor(product, logic, review, productDir, cases));
    const reveal = revealProblems(product, logic, review, productDir);
    if (reveal.length) throw new Error(`${where}/${REVIEW_FILE}: a field the review tool shows after a change has no usable sample:\n${reveal.join("\n")}`);
  }
  if (channel === DEV_CHANNEL) files.push({ path: BUILD_SOURCE_PATH, bytes: Buffer.from(buildSourceText(args.ref!), "utf8") });
  const crlf = carriageReturnProblems(files);
  if (crlf.length) throw new Error(`Release files with CRLF line endings:\n${crlf.join("\n")}`);
  // Dev names only: plain and next builds get no new refusal (the bucket's
  // patterns are anchored to the release name).
  const named = channel === DEV_CHANNEL ? channelPathProblems(files.map((f) => f.path)) : [];
  if (named.length) throw new Error(`Release files whose paths read as a channel's name:\n${named.join("\n")}`);

  const described = describeFiles(files);
  const manifest = releaseManifest({ product, files: described, sourceRepository: args.sourceRepository, sourceCommit: args.sourceCommit, build: args.build, source: args.source, channel, outputNames, responseData });
  for (const doc of Object.values(manifest.documents)) {
    if (!described.some((f) => f.path === doc.entry)) throw new Error(`document entry ${doc.entry} is not in the file list`);
  }
  const contractFile = files.find((f) => f.path === "contract.json");
  const disagree = declarationMismatches(manifest, JSON.parse(Buffer.from(contractFile!.bytes).toString("utf8")));
  if (disagree.length) throw new Error(disagree.join("\n"));

  const dir = join(args.outRoot ?? join(repoRoot, "dist", "releases"), manifest.definitionKey, manifest.releaseId);
  rmSync(dir, { recursive: true, force: true });
  for (const f of files) {
    const target = join(dir, ...f.path.split("/"));
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, f.bytes);
  }
  writeFileSync(join(dir, "release.json"), jsonText(manifest));
  return { dir, manifest, logicCode, warnings: [...names.warnings, ...reviewWarnings], review, designModels };
}

/* ---------- the PDF design review ---------- */

/** What review.ts is checked against, from the product. */
export function reviewTargetOf(product: AnyProductDefinition, cases: readonly string[]): ReviewTarget {
  const operations: ReviewTarget["operations"] = {};
  for (const [name, op] of Object.entries(product.operations)) {
    const schema = op.requestSchema as { properties?: unknown };
    const requestProperties = isObject(schema.properties) ? schema.properties : {};
    if (runtimeContractOf(product) === 2) {
      const p = product as ProductDefinition2;
      const runs = runOrderOf(p.operations[name]!.runs);
      const outputs = [...new Set(runs.flatMap((r) => p.services[p.operations[name]!.runs[r]!.service]?.workbook.outputs ?? []))];
      operations[name] = { requestProperties, outputs, runs };
    } else {
      operations[name] = { requestProperties, outputs: [...(product as ProductDefinition).operations[name]!.workbook.outputs], runs: null };
    }
  }
  return { documents: Object.keys(product.documents), operations, cases };
}

/** The font files of the review's document that lack the em dash design
 *  mode prints for a blank. */
export function blankFontProblems(files: { path: string; bytes: Uint8Array }[], document: string): string[] {
  const fonts = files.filter((f) => f.path.startsWith(`documents/${document}/`) && /\.(ttf|otf)$/i.test(f.path));
  if (fonts.length === 0) return [`documents/${document}/ has no font files`];
  const code = BLANK_DISPLAY.codePointAt(0)!;
  return fonts.filter((f) => !fontCodePoints(f.bytes).has(code)).map((f) => `${f.path} has no U+2014 (em dash)`);
}

/** A design-mode model of a saved case: the case's request on `base`'s
 *  answers (the case itself, or the base case the review tool would use). */
export interface DesignModel {
  name: string;
  base: string;
  model: Model;
  /** Sample mode (review.sampleValues): the numbers unblanked. */
  sample?: true;
}

/** The number the build's trace blanks to instead of 0
 *  (designTraceProblems): any value a page prints that changes with it
 *  came from a workbook figure that should have been blank. */
export const DESIGN_TRACE_VALUE = 7;

/** Design mode on every saved case (docs/FORMAT.md, "Design mode";
 *  docs/WORKBENCH.md), as the portal renders it. For each case, its
 *  request on its own answers and, when caseFor picks another case, on
 *  that base case's answers (the "workbench path": the review tool renders
 *  an edited request on its base case's answers). Each model must:
 *  - pass every model check and the model schema, with
 *    document.designPreview true;
 *  - print every workbook figure as a blank, except the columns review.ts
 *    keeps (designBlankProblems);
 *  - print nothing that changes when the blanked numbers do
 *    (designTraceProblems): a derived value built from a workbook figure;
 *  - print the real answer's years and ages: every number the real model
 *    reads from a kept column prints the same (designStructureProblems).
 *  Throws naming the case on the first failure; a product whose design
 *  mode fails cannot be built. The element IDs of each render are compared
 *  with the real render's where Typst runs (src/design-check.ts, and each
 *  product's tests/design.test.ts). */
export function designModelsFor(product: AnyProductDefinition, logic: AnyLogic, review: ReviewFileV1, productDir: string, cases: readonly string[]): DesignModel[] {
  if (cases.length === 0) throw new Error(`${REVIEW_FILE} needs saved cases: design mode starts from them`);
  const preparedOn = loadPreparedOn(productDir);
  const operation = review.operation;
  const op = own<{ modelSchema: Record<string, unknown> }>(product.operations, operation)!;
  const contract2 = runtimeContractOf(product) === 2;
  const runs = contract2 ? runOrderOf((product as ProductDefinition2).operations[operation]!.runs) : [];
  const out: DesignModel[] = [];
  for (const name of cases) {
    const request = contract2 ? loadCase2(productDir, name, runs).request : loadCase(productDir, name).request;
    const real = readGolden(productDir, name) as Model;
    for (const base of [...new Set([name, caseFor(review, request)])]) {
      const where = base === name ? `Design mode, case ${name}` : `Design mode, case ${name} on base case ${base} (caseFor)`;
      let model: Model;
      try {
        model = runDesignCase(product, logic, operation, productDir, name, preparedOn, review.placeholder, { base });
      } catch (error) {
        throw new Error(`${where}: ${error instanceof Error ? error.message : String(error)}`);
      }
      const problems = [
        ...checkModel(product, operation, model).map((p) => `${p.path}: ${p.message}`),
        ...validateSchema(op.modelSchema, model).map((p) => `${p.path}: ${p.message}`),
      ];
      const doc = (model as { document?: unknown }).document;
      if (!isObject(doc) || doc.designPreview !== true) problems.push("document.designPreview must be true in design mode (the pages print the design preview mark from it)");
      problems.push(...designBlankProblems(model, review));
      let traced: Model | null = null;
      try {
        traced = runDesignCase(product, logic, operation, productDir, name, preparedOn, review.placeholder, { base, blankTo: DESIGN_TRACE_VALUE });
      } catch (error) {
        problems.push(`shape refuses the answers with every blanked number ${DESIGN_TRACE_VALUE} instead of 0, so design mode depends on a blanked value: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (traced) problems.push(...designTraceProblems(model, traced));
      problems.push(...designStructureProblems(model, real, review));
      if (problems.length) throw new Error(`${where}: the model fails its checks:\n${problems.join("\n")}`);
      out.push({ name, base, model });
      if (review.sampleValues === true) out.push({ name, base, model: sampleModelFor(product, logic, operation, productDir, name, base, preparedOn, review, real, where), sample: true });
    }
  }
  return out;
}

/** A saved case's sample-mode model (review.sampleValues), checked: the
 *  model checks, document.designPreview and document.samplePreview true,
 *  and the real answer's structure (designStructureProblems). Its numbers
 *  are the base case's, so nothing is checked as blank. */
function sampleModelFor(product: AnyProductDefinition, logic: AnyLogic, operation: string, productDir: string, name: string, base: string, preparedOn: string, review: ReviewFileV1, real: Model, where: string): Model {
  const at = `${where}, sample mode`;
  let model: Model;
  try {
    model = runDesignCase(product, logic, operation, productDir, name, preparedOn, review.placeholder, { base, sample: true });
  } catch (error) {
    throw new Error(`${at}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const op = own<{ modelSchema: Record<string, unknown> }>(product.operations, operation)!;
  const problems = [
    ...checkModel(product, operation, model).map((p) => `${p.path}: ${p.message}`),
    ...validateSchema(op.modelSchema, model).map((p) => `${p.path}: ${p.message}`),
  ];
  const doc = (model as { document?: unknown }).document;
  if (!isObject(doc) || doc.designPreview !== true || doc.samplePreview !== true) problems.push("document.designPreview and document.samplePreview must be true in sample mode (the pages print the sample mark from them)");
  problems.push(...designStructureProblems(model, real, review));
  if (problems.length) throw new Error(`${at}: the model fails its checks:\n${problems.join("\n")}`);
  return model;
}

/** Every Num in a value, with its path. */
export function numsOf(v: unknown, path = "$"): { path: string; num: Num }[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => numsOf(x, `${path}[${i}]`));
  if (!isObject(v)) return [];
  if (Object.hasOwn(v, "display") && Object.hasOwn(v, "source")) return [{ path, num: v as unknown as Num }];
  return Object.entries(v).flatMap(([k, x]) => numsOf(x, `${path}.${k}`));
}

/** The column (or output) an output reference ends with:
 *  "current:Ledger[3].Age" -> "Age", "GuaranteedRate" -> "GuaranteedRate". */
export const columnOfRef = (ref: string) => /\.([^.[\]]+)$/.exec(ref)?.[1] ?? ref.replace(/^[a-z][A-Za-z0-9]*:/, "");

/** The output an output reference reads from:
 *  "current:Ledger[3].Age" -> "Ledger", "GuaranteedRate" -> "GuaranteedRate". */
export const outputOfRef = (ref: string) => /^[^.[]*/.exec(ref.replace(/^[a-z][A-Za-z0-9]*:/, ""))![0];

/** Whether review.ts keeps the value an output reference reads: its
 *  output's keepColumns list has its column, or "*" (the whole output; the
 *  only way to keep a scalar output). A column kept in one output keeps
 *  nothing in another. */
export const keptRef = (review: ReviewFileV1, ref: string): boolean => {
  const keys = Object.hasOwn(review.placeholder.keepColumns, outputOfRef(ref)) ? review.placeholder.keepColumns[outputOfRef(ref)]! : [];
  return keys.includes("*") || keys.includes(columnOfRef(ref));
};

/** A design-mode model's workbook figures that print: every Num read
 *  from an output prints as a blank (BLANK_DISPLAY), except one read from
 *  a column review.ts keeps. Also refuses a model with no blank at all. */
export function designBlankProblems(model: Model, review: ReviewFileV1): string[] {
  const nums = numsOf(model);
  const shown = nums.filter(({ num }) => num.source.kind === "output" && num.display !== BLANK_DISPLAY && !keptRef(review, num.source.ref));
  const out = shown.map(({ path, num }) => `${path} prints ${JSON.stringify(num.display)}, read from the workbook (${num.source.ref}); in design mode it must be blank (blank, from @illustrata/illustrations-kit/num)`);
  if (!nums.some(({ num }) => num.display === BLANK_DISPLAY)) out.push(`no number is blank (${BLANK_DISPLAY}): shape does not blank the workbook's figures in design mode`);
  return out;
}

/** The trace (designBlankProblems sees only a Num read straight from an
 *  output): the same design render with every blanked workbook number
 *  DESIGN_TRACE_VALUE instead of 0. What differs, other than a blank
 *  Num's value, was built from a workbook figure: a derived number or a
 *  text that prints it, or a choice (a row shown, a page added) that
 *  follows it, which design mode would print from a placeholder 0. Fix it
 *  in shape (blank it) or with a `set` rule. */
export function designTraceProblems(model: Model, traced: Model): string[] {
  const out: string[] = [];
  const walk = (a: unknown, b: unknown, path: string) => {
    if (out.length >= 20) return;
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) out.push(`${path} has ${a.length} entries, ${b.length} when the blanked numbers change: its length follows a workbook figure`);
      else a.forEach((x, i) => walk(x, b[i], `${path}[${i}]`));
      return;
    }
    if (isObject(a) && isObject(b)) {
      if (Object.hasOwn(a, "display") && Object.hasOwn(a, "source")) {
        if (a.display !== b.display && a.display !== BLANK_DISPLAY) {
          const source = a.source as { kind?: unknown; ref?: unknown };
          out.push(`${path} prints ${JSON.stringify(a.display)} (${String(source.kind)} ${String(source.ref)}), ${JSON.stringify(b.display)} when the blanked numbers change: it is built from a workbook figure and must be blank`);
        }
        return;
      }
      const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
      for (const k of keys) walk(a[k], b[k], `${path}.${k}`);
      return;
    }
    if (a !== b) out.push(`${path} is ${JSON.stringify(a)}, ${JSON.stringify(b)} when the blanked numbers change: it follows a workbook figure`);
  };
  walk(model, traced, "$");
  return out;
}

/** The structure check against the real answer: every number the real
 *  model reads from a column review.ts keeps (a ledger's years and ages)
 *  prints the same in the design-mode model, at the same place. A design
 *  render of a request on another case's answers must not print that
 *  case's ages or rows. */
export function designStructureProblems(model: Model, real: Model, review: ReviewFileV1): string[] {
  const design = new Map(numsOf(model).map(({ path, num }) => [path, num]));
  const out: string[] = [];
  for (const { path, num } of numsOf(real)) {
    if (num.source.kind !== "output" || !keptRef(review, num.source.ref)) continue;
    const d = design.get(path);
    if (!d) out.push(`${path}: the real answer prints ${JSON.stringify(num.display)} (${num.source.ref}); design mode has no number there`);
    else if (d.display !== num.display) out.push(`${path}: the real answer prints ${JSON.stringify(num.display)} (${num.source.ref}); design mode prints ${JSON.stringify(d.display)}`);
    if (out.length >= 20) break;
  }
  return out;
}

/** keepColumns against the saved cases: each kept key ("*" aside) must be
 *  a key in the output's value (a table's rows) in at least one saved case
 *  that has the output (an error otherwise: a misspelt column keeps
 *  nothing). An output no saved case has is a warning: the key cannot be
 *  checked. */
export function keepColumnProblems(review: ReviewFileV1, product: AnyProductDefinition, productDir: string, cases: readonly string[]): { errors: string[]; warnings: string[] } {
  const contract2 = runtimeContractOf(product) === 2;
  const runs = contract2 ? runOrderOf((product as ProductDefinition2).operations[review.operation]!.runs) : [];
  const values = new Map<string, unknown[]>();
  for (const name of cases) {
    const outputsList = contract2 ? Object.values(loadCase2(productDir, name, runs).answers).map((a) => a.outputs) : [loadCase(productDir, name).outputs];
    for (const outputs of outputsList) {
      if (!isObject(outputs)) continue;
      for (const [k, v] of Object.entries(outputs)) values.set(k, [...(values.get(k) ?? []), v]);
    }
  }
  const hasKey = (v: unknown, key: string): boolean =>
    Array.isArray(v) ? v.some((x) => hasKey(x, key)) : isObject(v) ? Object.hasOwn(v, key) || Object.values(v).some((x) => hasKey(x, key)) : false;
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const [output, keys] of Object.entries(review.placeholder.keepColumns)) {
    const seen = values.get(output);
    if (!seen) {
      warnings.push(`keepColumns.${output}: no saved case has the output ${output}, so its kept keys cannot be checked`);
      continue;
    }
    for (const key of keys) {
      if (key !== "*" && !seen.some((v) => hasKey(v, key))) errors.push(`keepColumns.${output}: no saved case's ${output} has a ${JSON.stringify(key)} key`);
    }
  }
  return { errors, warnings };
}

/** Every review input's field must be in the request of every base case
 *  (bases[].case and defaultCase); null is allowed. The portal starts the
 *  inputs panel from the base case's request and gives a field missing
 *  from it the schema's fallback (a select's first option, a number's min
 *  or 0, false), not an empty value, so the sample fill would never fill
 *  it there and the portal would send a request revealProblems never
 *  sent to prepare. */
export function baseFieldProblems(product: AnyProductDefinition, review: ReviewFileV1, productDir: string): string[] {
  const contract2 = runtimeContractOf(product) === 2;
  const runs = contract2 ? runOrderOf((product as ProductDefinition2).operations[review.operation]!.runs) : [];
  const caseNames = [...new Set([review.defaultCase, ...review.bases.map((b) => b.case)])];
  const out: string[] = [];
  for (const name of caseNames) {
    const request = (contract2 ? loadCase2(productDir, name, runs).request : loadCase(productDir, name).request) as Record<string, unknown>;
    const missing = review.inputs.filter((input) => !isObject(request) || !Object.hasOwn(request, input.field)).map((input) => input.field);
    if (missing.length) out.push(`fixtures/${name}.json's request has no ${missing.join(", ")} (give each a value, or null)`);
  }
  return out;
}

/** The sample check: from each base case's
 *  request, every other option of every shown select (and the other value
 *  of every toggle), with the review tool's sample fill applied
 *  (fillRevealedSamples), must not be refused by prepare for a field that
 *  change showed. Problems with fields that were already shown are the
 *  product's own rules (a combination it refuses) and are not reported. */
export function revealProblems(product: AnyProductDefinition, logic: AnyLogic, review: ReviewFileV1, productDir: string): string[] {
  const preparedOn = loadPreparedOn(productDir);
  const operation = review.operation;
  const schema = own<{ requestSchema: { properties?: Record<string, { enum?: unknown[] }> } }>(product.operations, operation)!.requestSchema;
  const contract2 = runtimeContractOf(product) === 2;
  const op = own<{ prepare: (request: unknown, context: never) => { ok: boolean; problems?: { field: string; message: string }[] } }>(logic.operations, operation);
  if (!op) return [`The logic has no operation "${operation}"`];
  const runs = contract2 ? runOrderOf((product as ProductDefinition2).operations[operation]!.runs) : [];
  const caseNames = [...new Set([review.defaultCase, ...review.bases.map((b) => b.case)])];
  const out = new Set<string>();
  for (const name of caseNames) {
    const start = (contract2 ? loadCase2(productDir, name, runs).request : loadCase(productDir, name).request) as Record<string, unknown>;
    for (const input of review.inputs) {
      if (input.control !== "select" && input.control !== "toggle") continue;
      if (!inputShown(review, input, start)) continue;
      const values = input.control === "toggle" ? [true, false] : (input.options?.map((o) => o.value) ?? schema.properties?.[input.field]?.enum ?? []);
      for (const value of values) {
        if (value === start[input.field]) continue;
        const { request } = fillRevealedSamples(review, start, { ...start, [input.field]: value });
        const shown = review.inputs.filter((i) => !inputShown(review, i, start) && inputShown(review, i, request));
        if (shown.length === 0) continue;
        const prepared = op.prepare(request, (contract2 ? { preparedOn } : { preparedOn, workbookVersion: null }) as never);
        if (prepared.ok) continue;
        for (const problem of prepared.problems ?? []) {
          const revealed = shown.find((i) => i.field === problem.field);
          if (!revealed) continue;
          out.add(
            revealed.sample === undefined
              ? `${revealed.field} (shown by ${input.field} = ${JSON.stringify(value)}) needs a sample: ${problem.message}`
              : `${revealed.field}'s sample ${JSON.stringify(revealed.sample)} is refused when ${input.field} = ${JSON.stringify(value)}: ${problem.message}`,
          );
        }
      }
    }
  }
  return [...out].sort();
}

/** Re-reads a release folder and checks it against its release.json: every
 *  file listed and no other, each size and SHA-256, the release ID, and the
 *  folder name. Returns the problems found. */
export function verifyReleaseDir(dir: string): string[] {
  const out: string[] = [];
  const manifest = JSON.parse(readFileSync(join(dir, "release.json"), "utf8")) as ReleaseManifest;
  const onDisk = walkFiles(dir).map((f) => relative(dir, f).split(sep).join("/")).filter((p) => p !== "release.json").sort();
  const listed = manifest.files.map((f) => f.path);
  for (const p of onDisk) if (!listed.includes(p)) out.push(`${p}: on disk but not in release.json`);
  for (const p of listed) if (!onDisk.includes(p)) out.push(`${p}: in release.json but not on disk`);
  for (const f of manifest.files) {
    const full = join(dir, ...f.path.split("/"));
    if (!existsSync(full)) continue;
    const bytes = readFileSync(full);
    if (bytes.length !== f.size || statSync(full).size !== f.size) out.push(`${f.path}: size ${bytes.length}, release.json says ${f.size}`);
    if (sha256Hex(bytes) !== f.sha256) out.push(`${f.path}: SHA-256 differs from release.json`);
    if (contentTypeFor(f.path) !== f.contentType) out.push(`${f.path}: content type ${f.contentType} is wrong`);
  }
  const id = sha256Hex(JSON.stringify(manifest.files.map((f) => ({ path: f.path, sha256: f.sha256, size: f.size, contentType: f.contentType }))));
  if (id !== manifest.releaseId) out.push(`releaseId ${manifest.releaseId} does not match the file list (${id})`);
  if (relative(join(dir, ".."), dir) !== manifest.releaseId) out.push("the folder name is not the release ID");
  const key = definitionKeyChannel(manifest.definitionKey, manifest.clientKey, manifest.productKey);
  if ("problem" in key) out.push(key.problem);
  out.push(...buildSourceProblems(dir, manifest, "channel" in key ? key.channel : null));
  for (const required of ["logic.mjs", "contract.json"]) if (!listed.includes(required)) out.push(`${required} is missing`);
  out.push(...manifestVersionProblems(manifest));
  // contract.json is in the release ID and release.json is not, so
  // release.json must say the same as contract.json wherever both speak.
  const contractPath = join(dir, "contract.json");
  if (listed.includes("contract.json") && existsSync(contractPath)) {
    let contract: unknown;
    try {
      contract = JSON.parse(readFileSync(contractPath, "utf8"));
    } catch {
      out.push("contract.json is not JSON");
    }
    if (contract !== undefined) out.push(...declarationMismatches(manifest, contract));
    // review.json, when the release has one, checked against the release's
    // own contract, documents and saved cases.
    if (contract !== undefined && listed.includes(REVIEW_JSON) && existsSync(join(dir, REVIEW_JSON))) {
      let review: unknown;
      try {
        review = JSON.parse(readFileSync(join(dir, REVIEW_JSON), "utf8"));
      } catch {
        out.push(`${REVIEW_JSON} is not JSON`);
      }
      if (review !== undefined) out.push(...reviewProblems(review, reviewTargetOfRelease(manifest, contract)).map((p) => `${REVIEW_JSON}: ${p}`));
    }
  }
  return out;
}

/** The branch identity file and source of a release folder: a Dev build
 *  has BUILD_SOURCE_PATH, exactly buildSourceText of a ref the Dev rule
 *  accepts, and, when it has a source, that source's ref; any other build
 *  has neither. */
function buildSourceProblems(dir: string, manifest: ReleaseManifest, channel: string | null): string[] {
  // manifestVersionProblems checks the source itself.
  const listed = manifest.files.some((f) => f.path === BUILD_SOURCE_PATH);
  const hasSource = Object.hasOwn(manifest, "source");
  if (channel !== DEV_CHANNEL) return listed ? [`${BUILD_SOURCE_PATH} is only for a Dev build`] : [];
  const out: string[] = [];
  if (!listed) return [...out, `${BUILD_SOURCE_PATH} is missing: a Dev build names its branch in it`];
  const full = join(dir, ...BUILD_SOURCE_PATH.split("/"));
  if (!existsSync(full)) return out;
  const text = readFileSync(full, "utf8");
  let ref: unknown;
  try {
    ref = (JSON.parse(text) as { ref?: unknown }).ref;
  } catch {
    return [...out, `${BUILD_SOURCE_PATH} is not JSON`];
  }
  const problem = typeof ref === "string" ? devBranchProblem(ref) : `${BUILD_SOURCE_PATH} has no ref`;
  if (problem) return [...out, `${BUILD_SOURCE_PATH}: ${problem}`];
  if (text !== buildSourceText(ref as string)) out.push(`${BUILD_SOURCE_PATH} must be exactly {"version":1,"ref":"refs/heads/<branch>"} and a line break`);
  if (hasSource && isObject(manifest.source) && manifest.source.ref !== ref) out.push(`release.json: source.ref is not the branch in ${BUILD_SOURCE_PATH}`);
  return out;
}

/** The branch a Dev release folder was built for (BUILD_SOURCE_PATH's
 *  ref), or null for any other release. Assumes it verified. */
export function releaseBranchRef(dir: string, manifest: Pick<ReleaseManifest, "files">): string | null {
  if (!manifest.files.some((f) => f.path === BUILD_SOURCE_PATH)) return null;
  return (JSON.parse(readFileSync(join(dir, ...BUILD_SOURCE_PATH.split("/")), "utf8")) as { ref: string }).ref;
}

/** What review.json is checked against, from a built release: the
 *  request schemas in contract.json, the declared outputs and runs, the
 *  documents and the saved cases listed. */
export function reviewTargetOfRelease(manifest: ReleaseManifest, contract: unknown): ReviewTarget {
  const c = isObject(contract) ? contract : {};
  const contractOps = isObject(c.operations) ? c.operations : {};
  const operations: ReviewTarget["operations"] = {};
  for (const [name, op] of Object.entries(manifest.operations ?? {})) {
    const co = isObject(contractOps[name]) ? (contractOps[name] as Record<string, unknown>) : {};
    const request = isObject(co.request) ? co.request : {};
    const requestProperties = isObject(request.properties) ? request.properties : {};
    if (manifest.schemaVersion === 2) {
      const runs = isObject(op) && isObject((op as { runs?: unknown }).runs) ? (op as { runs: Record<string, { service: string }> }).runs : {};
      const outputs = [...new Set(Object.values(runs).flatMap((r) => manifest.services[r.service]?.workbook.outputs ?? []))];
      operations[name] = { requestProperties, outputs, runs: Object.keys(runs) };
    } else {
      operations[name] = { requestProperties, outputs: (op as ReleaseManifest1["operations"][string]).workbook?.outputs ?? [], runs: null };
    }
  }
  const cases = manifest.files.map((f) => /^fixtures\/([a-z0-9]+(?:-[a-z0-9]+)*)\.json$/.exec(f.path)?.[1]).filter((n): n is string => !!n && n !== "context" && !n.endsWith(".model"));
  return { documents: Object.keys(manifest.documents ?? {}), operations, cases };
}
