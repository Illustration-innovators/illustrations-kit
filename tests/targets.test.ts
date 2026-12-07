/* Which products the kit's commands act on (src/targets.ts), against made-up
   repository folders, and the command line run for real on a sample. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkProductKey, listProducts, misnamedProducts, onlyProductKey, optionArgs, parseArgs, printTarget, productsFor, toolTargets } from "../src/targets.ts";
import { illustrations, projectCopy } from "./helpers.ts";
import { sampleKey, sampleRoot } from "./sample-product.ts";

const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

/** A repository folder with these products (and their tools). */
function repoWith(products: Record<string, string[]>, extras: string[] = []): string {
  const root = mkdtempSync(join(tmpdir(), "illustrations-targets-"));
  roots.push(root);
  for (const [key, tools] of Object.entries(products)) {
    mkdirSync(join(root, "products", key, "tools"), { recursive: true });
    writeFileSync(join(root, "products", key, "product.ts"), "export default {};\n");
    for (const t of tools) writeFileSync(join(root, "products", key, "tools", `${t}.ts`), "\n");
  }
  for (const dir of extras) mkdirSync(join(root, "products", dir), { recursive: true });
  return root;
}

describe("the products", () => {
  it("are the folders under products/ with a product.ts, sorted", () => {
    const root = repoWith({ "b-two": [], "a-one": [] }, ["notes", "Bad_Name"]);
    writeFileSync(join(root, "products", "Bad_Name", "product.ts"), "\n");
    expect(listProducts(root)).toStrictEqual(["a-one", "b-two"]);
    expect(misnamedProducts(root)).toStrictEqual(["Bad_Name"]);
    expect(listProducts(sampleRoot)).toContain(sampleKey);
  });

  it("are none when there is no products folder", () => {
    const root = mkdtempSync(join(tmpdir(), "illustrations-targets-"));
    roots.push(root);
    expect(listProducts(root)).toStrictEqual([]);
    expect(() => productsFor(root, undefined)).toThrow(/There are no products/);
  });

  it("are all acted on when no key is given, or only the named one", () => {
    const root = repoWith({ "a-one": [], "b-two": [] });
    expect(productsFor(root, undefined)).toStrictEqual(["a-one", "b-two"]);
    expect(productsFor(root, "b-two")).toStrictEqual(["b-two"]);
  });

  it("refuse a key that is not a product, and list the products", () => {
    const root = repoWith({ "a-one": [], "b-two": [] }, ["notes"]);
    expect(() => checkProductKey(root, "notes")).toThrow('There is no product "notes" (products/notes/product.ts). Products: a-one, b-two');
    expect(() => productsFor(root, "../a-one")).toThrow(/There is no product/);
  });
});

describe("the arguments", () => {
  it("split into positionals and options with values", () => {
    expect(parseArgs(["a-one", "--out", "/x"], ["--out"])).toStrictEqual({ positionals: ["a-one"], options: { "--out": "/x" } });
    expect(parseArgs(["--out", "/x"], ["--out"])).toStrictEqual({ positionals: [], options: { "--out": "/x" } });
    expect(optionArgs({ "--document": "illustration", "--out": "/x.pdf" })).toStrictEqual(["--document", "illustration", "--out", "/x.pdf"]);
  });

  it("refuse an unknown option, an option without a value and an option given twice", () => {
    expect(() => parseArgs(["--bucket", "b"], ["--out"])).toThrow("Unknown option --bucket (options: --out)");
    expect(() => parseArgs(["--out"], ["--out"])).toThrow("--out needs a value");
    expect(() => parseArgs(["--out", "--png"], ["--out", "--png"])).toThrow("--out needs a value");
    expect(() => parseArgs(["--out", "a", "--out", "b"], ["--out"])).toThrow("--out is given twice");
  });

  it("take at most one product key", () => {
    expect(onlyProductKey("build-release", [])).toBeUndefined();
    expect(onlyProductKey("build-release", ["a-one"])).toBe("a-one");
    expect(() => onlyProductKey("build-release", ["a-one", "b-two"])).toThrow("build-release takes at most one product key, not a-one b-two");
  });
});

describe("print", () => {
  it("takes the product key and the case", () => {
    const root = repoWith({ "a-one": [], "b-two": [] });
    expect(printTarget(root, ["b-two", "sample"])).toStrictEqual({ productKey: "b-two", caseName: "sample" });
    expect(() => printTarget(root, ["c-three", "sample"])).toThrow(/There is no product "c-three"/);
  });

  it("may leave the key out when there is exactly one product", () => {
    expect(printTarget(repoWith({ "a-one": [] }), ["sample"])).toStrictEqual({ productKey: "a-one", caseName: "sample" });
  });

  it("refuses to guess the product when there are several, and lists them", () => {
    expect(() => printTarget(repoWith({ "a-one": [], "b-two": [] }), ["sample"])).toThrow("There are 2 products; name one: print <productKey> sample. Products: a-one, b-two");
  });

  it("asks for a case when only a product key is given, and refuses no case or too many arguments", () => {
    const root = repoWith({ "a-one": [] });
    expect(() => printTarget(root, ["a-one"])).toThrow(/Name a saved case of a-one/);
    expect(() => printTarget(root, [])).toThrow(/Usage: print \[productKey\] <case>/);
    expect(() => printTarget(root, ["a-one", "sample", "x"])).toThrow(/Usage: print/);
  });
});

describe("tool", () => {
  it("runs for every product that has the tool, or for the named one", () => {
    const root = repoWith({ "a-one": ["printable"], "b-two": [], "c-three": ["printable"] });
    expect(toolTargets(root, ["printable"])).toStrictEqual({ tool: "printable", productKeys: ["a-one", "c-three"] });
    expect(toolTargets(root, ["printable", "c-three"])).toStrictEqual({ tool: "printable", productKeys: ["c-three"] });
  });

  it("refuses a product without the tool, a tool no product has and a bad name", () => {
    const root = repoWith({ "a-one": ["printable"], "b-two": [] });
    expect(() => toolTargets(root, ["printable", "b-two"])).toThrow("products/b-two/tools/printable.ts does not exist");
    expect(() => toolTargets(root, ["other"])).toThrow("No product has tools/other.ts");
    expect(() => toolTargets(root, ["../x"])).toThrow(/is not a tool name/);
    expect(() => toolTargets(root, [])).toThrow("Usage: tool <name> [productKey]");
  });
});

describe("the command line", () => {
  const project = projectCopy(sampleRoot);
  roots.push(project);
  const cli = (...args: string[]) => illustrations(project, args).stderr;

  it("refuses a product that does not exist and an unknown option before doing anything", () => {
    expect(cli("build-release", "no-such-product")).toMatch(/There is no product "no-such-product"/);
    expect(cli("approve-fixtures", "--out", "x")).toMatch(/Unknown option --out/);
    expect(cli("print", sampleKey)).toMatch(new RegExp(`Name a saved case of ${sampleKey}`));
  });
});
