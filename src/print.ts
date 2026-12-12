/* Printing a product's documents locally, and the stored page text.

   illustrations print [productKey] <case> [--document <name>] [--out <file.pdf>] [--png <dir>] [--design]
       Prints one saved case's approved model (fixtures/<case>.model.json)
       (with --design, the case in design mode instead: its answers
       blanked by the product's review.ts and run through the product's
       source prepare and shape, docs/FORMAT.md "Design mode")
       with the standard Typst program, using the command the
       release format fixes: run from the document's folder, with
       --root . --font-path fonts --ignore-system-fonts
       --ignore-embedded-fonts and a fixed --creation-timestamp. --png also
       writes one PNG per page at 192 pixels per inch.
   illustrations approve-pages [productKey] [--document <name>]
       Prints every saved case and writes fixtures/<case>.<document>.pages.json:
       the page count and the text of each page. The page tests compare each
       print with these files. Review the diff before committing them.

   src/cli.ts works out the product (src/targets.ts): print may leave the
   key out only when there is one product; approve-pages without a key
   runs for every product.

   The Typst program is `typst` on PATH, or the TYPST environment variable.
   Its version must equal the document's engineVersion.

   Printing fails, as on the portal's renderer, on any Typst warning and on
   any character the fonts do not have (it would print as a blank). Local
   printing still differs from the renderer in one way that matters: the
   Typst program will download packages and read the clock. The release
   build refuses both in a template (src/release.ts, scanTypst), and the
   renderer refuses them at print time.

   The model reaches Typst as the input "data", one command-line argument,
   minified, as the renderer passes it. Linux allows at most 128 KiB in one
   argument, so a model whose argument is over MODEL_ARGUMENT_LIMIT bytes is
   printed from a file instead: the kit copies the document folder to a
   temporary folder, writes the model there as MODEL_FILE, and passes
   `--input model-file=/kit-model.json`. Only a document that opts in can be
   printed that way: its entry reads
   `sys.inputs.at("model-file", default: none)` and, when it is set, loads
   the model with json(...), and otherwise reads sys.inputs.data as before.
   The portal's renderer always passes the model in the input and provides
   no other file, so there the document takes the input path. A larger
   model for a document that does not opt in fails with a clear message. */

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { fixturesDir, jsonText, listCases, loadPreparedOn, runDesignCase } from "./fixtures.ts";
import { productPath } from "./layout.ts";
import { loadProduct, loadSourceLogic, productDirFor } from "./release.ts";
import { loadReviewExport, type ReviewFileV1 } from "./review.ts";
import type { AnyProductDefinition, DocumentDeclaration } from "./types.ts";

/** The PDF creation time every local print uses (2025-11-17T00:00:00Z), the
 *  format's reference value. */
export const PRINT_TIMESTAMP = 1763337600;

export const typstProgram = () => process.env.TYPST || "typst";

/** The Typst program's version, for example "0.15.1". */
export function typstVersion(program = typstProgram()): string {
  const out = execFileSync(program, ["--version"], { encoding: "utf8" });
  const match = /^typst (\d+\.\d+\.\d+)/.exec(out.trim());
  if (!match?.[1]) throw new Error(`Could not read the Typst version from "${out.trim()}"`);
  return match[1];
}

export interface DocumentRef {
  name: string;
  declaration: DocumentDeclaration;
  /** products/<key>/documents/<name>/ (the products folder: src/layout.ts) */
  dir: string;
}

/** The named document, or the product's only document when no name is given. */
export function documentOf(repoRoot: string, product: Pick<AnyProductDefinition, "productKey" | "documents">, name?: string): DocumentRef {
  const names = Object.keys(product.documents);
  const chosen = name ?? (names.length === 1 ? names[0] : undefined);
  if (!chosen) throw new Error(`${productPath(repoRoot, product.productKey)} declares ${names.length} documents; name one with --document`);
  const declaration = Object.hasOwn(product.documents, chosen) ? product.documents[chosen] : undefined;
  if (!declaration) throw new Error(`${productPath(repoRoot, product.productKey)} declares no document "${chosen}"`);
  return { name: chosen, declaration, dir: join(productDirFor(repoRoot, product.productKey), "documents", chosen) };
}

/** The approved model of a saved case, as the text the Typst program gets. */
export function caseModelText(productDir: string, caseName: string): string {
  const path = join(fixturesDir(productDir), `${caseName}.model.json`);
  if (!existsSync(path)) throw new Error(`fixtures/${caseName}.model.json does not exist: run npx --no-install illustrations approve-fixtures`);
  return readFileSync(path, "utf8");
}

/** The world flags: the document folder is the root and the only font
 *  source, as on the renderer. */
const worldFlags = ["--root", ".", "--font-path", "fonts", "--ignore-system-fonts", "--ignore-embedded-fonts"];

/** The --input argument that carries the model: data=<the model, minified>. */
export const modelArgument = (modelText: string) => `data=${JSON.stringify(JSON.parse(modelText))}`;

/** The largest model argument the kit passes on the command line, in
 *  bytes; well under Linux's 128 KiB for one argument, and on Windows well
 *  under its 32 KiB for the whole command line (local printing only; the
 *  release build and the renderer do not depend on it). */
export const MODEL_ARGUMENT_LIMIT = process.platform === "win32" ? 24 * 1024 : 64 * 1024;
/** The file a large model is written to, at the root of a copy of the
 *  document folder. */
export const MODEL_FILE = "kit-model.json";

/** True when the document's entry reads the model-file input. */
export function readsModelFile(doc: DocumentRef): boolean {
  const entry = readFileSync(join(doc.dir, doc.declaration.entry), "utf8");
  return /sys\.inputs\.at\(\s*"model-file"/.test(entry);
}

/** How the model reaches Typst: "argument" (the input data) or "file". */
export type ModelPassing = "argument" | "file";

/** Runs `run(cwd, inputFlags)` with the model passed as `how` says, or as
 *  the model's size calls for: the folder to run Typst in and the flags
 *  that carry the model. */
function withModel<T>(doc: DocumentRef, modelText: string, how: ModelPassing | undefined, run: (cwd: string, flags: string[]) => T): T {
  const argument = modelArgument(modelText);
  const passing = how ?? (Buffer.byteLength(argument) > MODEL_ARGUMENT_LIMIT ? "file" : "argument");
  if (passing === "argument") return run(doc.dir, ["--input", argument]);
  if (!readsModelFile(doc)) {
    throw new Error(
      `The model is ${Buffer.byteLength(argument)} bytes as a command-line argument, over the ${MODEL_ARGUMENT_LIMIT} the kit passes that way, and document ${doc.name} does not read sys.inputs.at("model-file"). Let the document read the model from that file (the kit's docs/WORKING.md, "Print locally"), or make the model smaller.`,
    );
  }
  if (existsSync(join(doc.dir, MODEL_FILE))) throw new Error(`Document ${doc.name} has a file named ${MODEL_FILE}, which the kit writes the model to`);
  const tmp = mkdtempSync(join(tmpdir(), "illustrations-model-"));
  try {
    const copy = join(tmp, "document");
    cpSync(doc.dir, copy, { recursive: true });
    writeFileSync(join(copy, MODEL_FILE), JSON.stringify(JSON.parse(modelText)));
    return run(copy, ["--input", `model-file=/${MODEL_FILE}`]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Runs the Typst program. Fails with Typst's message when it fails, and
 *  also when it succeeds with a warning, as the renderer does. */
function runTypst(program: string, args: string[], cwd: string, what: string): string {
  const result = spawnSync(program, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw new Error(`Typst could not ${what}: ${result.error.message}`);
  const stderr = (result.stderr ?? "").trim();
  if (result.status !== 0) throw new Error(`Typst could not ${what}:\n${stderr || `exit status ${String(result.status)}`}`);
  if (stderr) throw new Error(`Typst printed a warning while it ${what === "print" ? "printed" : "read the layout"}, which the renderer refuses:\n${stderr}`);
  return result.stdout;
}

/** Fails when a printed PDF has a character its fonts do not have: pdf.js
 *  reads such a glyph as U+0000 (or U+FFFD). The renderer refuses the
 *  same print. */
export async function checkGlyphs(bytes: Uint8Array): Promise<void> {
  const { pages } = await pdfText(bytes);
  const missing = pages.flatMap((text, i) => (/[\u0000\uFFFD]/.test(text) ? [`page ${i + 1}`] : []));
  if (missing.length) throw new Error(`The print has characters its fonts do not have (printed as blanks) on ${missing.join(", ")}`);
}

function checkVersion(doc: DocumentRef, program: string) {
  const version = typstVersion(program);
  if (version !== doc.declaration.engineVersion) {
    throw new Error(`${program} is Typst ${version}; document ${doc.name} needs ${doc.declaration.engineVersion}`);
  }
}

/** Prints a model to `out` (a .pdf, or a .png pattern with {p}). Throws with
 *  Typst's message when it fails or warns. Check a PDF's glyphs with
 *  checkGlyphs, or print with printModelBytes, which does. */
export function printModel(doc: DocumentRef, modelText: string, out: string, options: { ppi?: number; program?: string; passing?: ModelPassing } = {}) {
  const program = options.program ?? typstProgram();
  checkVersion(doc, program);
  mkdirSync(dirname(out), { recursive: true });
  const target = resolve(out);
  withModel(doc, modelText, options.passing, (cwd, flags) => {
    const args = [
      "compile",
      ...worldFlags,
      "--creation-timestamp", String(PRINT_TIMESTAMP),
      ...flags,
      ...(options.ppi ? ["--ppi", String(options.ppi)] : []),
      doc.declaration.entry,
      target,
    ];
    runTypst(program, args, cwd, "print");
  });
}

/** A layout mark the document records (see lib/shell.typ, layout-mark): where
 *  a block of content ends and the lowest point it may reach, in CSS pixels
 *  from the top of the page. */
export interface LayoutMark {
  name: string;
  page: number;
  y: number;
  limit: number;
}

/** Every layout mark the document records for this model, in document order. */
export function layoutMarks(doc: DocumentRef, modelText: string, program = typstProgram()): LayoutMark[] {
  checkVersion(doc, program);
  return withModel(doc, modelText, undefined, (cwd, flags) =>
    JSON.parse(runTypst(program, ["eval", "query(<layout>).map(it => it.value)", "--in", doc.declaration.entry, ...worldFlags, ...flags], cwd, "lay out")) as LayoutMark[]);
}

/** A width mark (lib/fit.typ): the width of a text's widest line as Typst
 *  laid it out (or its unbroken width, when a line may run past its
 *  column), and the width of its column, in CSS pixels. */
export interface WidthMark {
  name: string;
  page: number;
  width: number;
  limit: number;
}

/** Every width mark the document records for this model, in document order. */
export function widthMarks(doc: DocumentRef, modelText: string, program = typstProgram()): WidthMark[] {
  checkVersion(doc, program);
  return withModel(doc, modelText, undefined, (cwd, flags) =>
    JSON.parse(runTypst(program, ["eval", "query(<layout-width>).map(it => it.value)", "--in", doc.declaration.entry, ...worldFlags, ...flags], cwd, "lay out")) as WidthMark[]);
}

/** An element label for the PDF design review (lib/review.typ, review-el):
 *  its ID and the page it starts on. */
export interface ReviewElement {
  id: string;
  page: number;
}

/** The element IDs pattern (docs/PAGES.md):
 *  lower-case [a-z0-9-] segments joined by ".". */
export const REVIEW_ELEMENT_ID = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

/** Every element label the document records for this model, in document
 *  order: lib/review.typ writes a `metadata(id)<review-el>` with each
 *  `rv:<id>` label, so the labels can be listed without knowing them. */
export function reviewElements(doc: DocumentRef, modelText: string, program = typstProgram()): ReviewElement[] {
  checkVersion(doc, program);
  return withModel(doc, modelText, undefined, (cwd, flags) =>
    JSON.parse(runTypst(program, ["eval", "query(<review-el>).map(it => (id: it.value, page: it.location().page()))", "--in", doc.declaration.entry, ...worldFlags, ...flags], cwd, "lay out")) as ReviewElement[]);
}

/** Problems with a render's element labels: an ID that breaks the pattern,
 *  or one used twice (an element on two pages is one label in a breakable
 *  block, recorded once). */
export function reviewElementProblems(elements: readonly ReviewElement[]): string[] {
  const out: string[] = [];
  const seen = new Map<string, number>();
  for (const e of elements) {
    if (typeof e.id !== "string" || !REVIEW_ELEMENT_ID.test(e.id)) out.push(`element ID ${JSON.stringify(e.id)} (page ${e.page}) is not lower-case [a-z0-9-] segments joined by "."`);
    else if (seen.has(e.id)) out.push(`element ID ${e.id} is used twice in one render (pages ${seen.get(e.id)} and ${e.page})`);
    else seen.set(e.id, e.page);
  }
  return out;
}

/** The page count and the text of each page of a PDF. Text items are joined
 *  as pdf.js reports them, one line per line break, spaces collapsed. */
export async function pdfText(bytes: Uint8Array): Promise<{ pageCount: number; pages: string[] }> {
  const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, isEvalSupported: false, verbosity: 0 }).promise;
  try {
    const pages: string[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items) {
        if (!("str" in item)) continue;
        text += item.str;
        if (item.hasEOL) text += "\n";
      }
      pages.push(
        text
          .split("\n")
          .map((line) => line.replace(/\s+/g, " ").trim())
          .filter((line) => line.length > 0)
          .join("\n"),
      );
    }
    return { pageCount: pdf.numPages, pages };
  } finally {
    await pdf.destroy();
  }
}

/** A run of text on a PDF page as pdf.js reports it: where it starts (x from
 *  the left edge, y of its baseline from the top edge), how wide it is and
 *  its font size, in points. */
export interface TextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  size: number;
}

/** The text runs of each page of a PDF, in the order pdf.js reports them. */
export async function pdfTextItems(bytes: Uint8Array): Promise<TextItem[][]> {
  const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, isEvalSupported: false, verbosity: 0 }).promise;
  try {
    const pages: TextItem[][] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const height = page.view[3]! - page.view[1]!;
      const content = await page.getTextContent();
      const items: TextItem[] = [];
      for (const item of content.items) {
        if (!("str" in item) || item.str.trim() === "") continue;
        const [a, b, , , e, f] = item.transform as number[];
        items.push({ str: item.str, x: e!, y: height - f!, width: item.width, size: Math.hypot(a!, b!) });
      }
      pages.push(items);
    }
    return pages;
  } finally {
    await pdf.destroy();
  }
}

export const pagesPath =(productDir: string, caseName: string, document: string) => join(fixturesDir(productDir), `${caseName}.${document}.pages.json`);

/** Prints a model to a temporary file, checks its glyphs and returns its bytes. */
export async function printModelBytes(doc: DocumentRef, modelText: string, passing?: ModelPassing): Promise<Uint8Array> {
  const tmp = mkdtempSync(join(tmpdir(), "illustrations-print-"));
  try {
    const out = join(tmp, "print.pdf");
    printModel(doc, modelText, out, { passing });
    const bytes = readFileSync(out);
    await checkGlyphs(bytes);
    return bytes;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Prints a saved case, checks its glyphs and returns its bytes. */
export const printCaseBytes = (doc: DocumentRef, productDir: string, caseName: string) => printModelBytes(doc, caseModelText(productDir, caseName));

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

/** A saved case's design-mode model (docs/FORMAT.md, "Design mode"), from
 *  the product's source logic and review.ts, as text for Typst. */
export async function designModelText(repoRoot: string, productKey: string, caseName: string): Promise<string> {
  const productDir = productDirFor(repoRoot, productKey);
  const review = (await loadReviewExport(productDir)) as ReviewFileV1 | null;
  if (review === null) throw new Error(`${productPath(repoRoot, productKey)} has no review.ts, so it has no design mode`);
  const product = await loadProduct(repoRoot, productKey);
  const logic = await loadSourceLogic(repoRoot, productKey);
  return jsonText(runDesignCase(product, logic, review.operation, productDir, caseName, loadPreparedOn(productDir), review.placeholder));
}

/** The kit's print and approve-pages commands (called from src/cli.ts). */
export async function runPrintCommand(repoRoot: string, command: string, target: string, rest: string[]): Promise<void> {
  const product = await loadProduct(repoRoot, target);
  const productDir = productDirFor(repoRoot, target);
  const doc = documentOf(repoRoot, product, option(rest, "--document"));
  if (command === "print") {
    const caseName = rest[0];
    if (!caseName || caseName.startsWith("--")) throw new Error("Usage: print [productKey] <case> [--document <name>] [--out <file.pdf>] [--png <dir>] [--design]");
    const design = option(rest, "--design") !== undefined;
    const modelText = design ? await designModelText(repoRoot, target, caseName) : caseModelText(productDir, caseName);
    const out = resolve(option(rest, "--out") ?? join(repoRoot, "dist", "print", target, `${caseName}${design ? ".design" : ""}.${doc.name}.pdf`));
    printModel(doc, modelText, out);
    await checkGlyphs(readFileSync(out));
    const { pageCount } = await pdfText(readFileSync(out));
    console.log(`Printed ${target} ${caseName} (${doc.name}, ${pageCount} pages) to ${out}`);
    const png = option(rest, "--png");
    if (png) {
      const pattern = join(resolve(png), `${caseName}-{p}.png`);
      printModel(doc, modelText, pattern, { ppi: 192 });
      console.log(`  page images: ${pattern}`);
    }
    return;
  }
  // approve-pages: every case is printed and read before any file is written.
  const results = [];
  for (const caseName of listCases(productDir)) {
    const text = await pdfText(await printCaseBytes(doc, productDir, caseName));
    results.push({ caseName, text });
  }
  for (const { caseName, text } of results) {
    writeFileSync(pagesPath(productDir, caseName, doc.name), jsonText({ document: doc.name, pageCount: text.pageCount, pages: text.pages }));
  }
  console.log(`Wrote ${results.length} page-text files in ${productPath(repoRoot, target)}/fixtures/. Review the diff before committing.`);
}
