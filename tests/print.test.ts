/* Printing a model too large for one command-line argument: the kit
   writes it to a file in a copy of the document folder for a document that
   opts in (sys.inputs.at("model-file")), and refuses with a clear message
   for one that does not. Documents here draw shapes only, so they need no
   font. Needs Typst 0.15.1. */

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { layoutMarks, MODEL_ARGUMENT_LIMIT, modelArgument, printModelBytes, readsModelFile, type DocumentRef } from "../src/print.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function tempDoc(readModel: string): DocumentRef {
  const dir = mkdtempSync(join(tmpdir(), "illustrations-kit-print-"));
  dirs.push(dir);
  writeFileSync(
    join(dir, "main.typ"),
    `${readModel}
#set page(width: 200pt, height: 100pt, margin: 10pt)
#rect(width: m.w * 1pt, height: 10pt, fill: blue)
#metadata((name: "end", page: 1, y: 0, limit: m.items.len()))<layout>
`,
  );
  return { name: "test", declaration: { entry: "main.typ", engine: "typst", engineVersion: "0.15.1" }, dir };
}

const BOTH = `#let file = sys.inputs.at("model-file", default: none)
#let m = if file != none { json(file) } else { json(bytes(sys.inputs.at("data"))) }`;
const ARGUMENT_ONLY = `#let m = json(bytes(sys.inputs.at("data")))`;

const small = JSON.stringify({ w: 50, items: [1, 2] });
const large = JSON.stringify({ w: 80, items: Array.from({ length: 20000 }, (_, i) => `item ${i}`) });

describe("printing a model", () => {
  it("knows which documents read the model from a file", () => {
    expect(readsModelFile(tempDoc(BOTH))).toBe(true);
    expect(readsModelFile(tempDoc(ARGUMENT_ONLY))).toBe(false);
    expect(Buffer.byteLength(modelArgument(large))).toBeGreaterThan(MODEL_ARGUMENT_LIMIT);
  });

  it("gives byte-identical PDFs from the argument and from the file", async () => {
    const doc = tempDoc(BOTH);
    const a = await printModelBytes(doc, small, "argument");
    const f = await printModelBytes(doc, small, "file");
    expect(Buffer.from(f).equals(Buffer.from(a))).toBe(true);
  });

  it("prints a large model from a file, for a document that reads one, and leaves the document folder as it was", async () => {
    const doc = tempDoc(BOTH);
    const bytes = await printModelBytes(doc, large);
    expect(Buffer.from(bytes).subarray(0, 5).toString()).toBe("%PDF-");
    expect(layoutMarks(doc, large)).toStrictEqual([{ name: "end", page: 1, y: 0, limit: 20000 }]);
    expect(readdirSync(doc.dir)).toStrictEqual(["main.typ"]);
  });

  it("refuses a large model for a document that does not read one from a file", async () => {
    const doc = tempDoc(ARGUMENT_ONLY);
    await expect(printModelBytes(doc, large)).rejects.toThrow(new RegExp(`over the ${MODEL_ARGUMENT_LIMIT} the kit passes that way, and document test does not read sys\\.inputs\\.at\\("model-file"\\)`));
    expect(() => layoutMarks(doc, large)).toThrow(/does not read sys\.inputs\.at\("model-file"\)/);
    // A small one still prints from the argument.
    await expect(printModelBytes(doc, small)).resolves.toBeInstanceOf(Uint8Array);
  });
});
