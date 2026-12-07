/* What the command line loads before it knows the command (src/cli.ts). The
   publish job can ask for AWS credentials, so what it runs
   (build-release --skip-design-print, publish) must not load an npm package
   it does not need. */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { kitRoot } from "./helpers.ts";

/** The packages a built module imports statically, itself and through the
 *  kit's other modules. */
function packagesOf(start: string): string[] {
  const seen = new Set<string>();
  const packages = new Set<string>();
  const read = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    const file = ts.createSourceFile(name, readFileSync(join(kitRoot, "dist", name), "utf8"), ts.ScriptTarget.Latest);
    for (const s of file.statements) {
      if (!(ts.isImportDeclaration(s) || ts.isExportDeclaration(s)) || !s.moduleSpecifier) continue;
      const from = (s.moduleSpecifier as ts.StringLiteral).text;
      if (from.startsWith("./")) read(from.slice(2));
      else if (!from.startsWith("node:")) packages.add(from);
    }
  };
  read(start);
  return [...packages].sort();
}

describe("the command line", () => {
  it("loads only esbuild and TypeScript for the commands the publish job runs", () => {
    expect(packagesOf("cli.js")).toStrictEqual(["esbuild", "typescript"]);
    expect(packagesOf("publish.js")).toStrictEqual(["esbuild", "typescript"]);
    // The check itself sees what it looks for.
    expect(packagesOf("doctor.js")).toContain("yaml");
    expect(packagesOf("print.js")).toContain("pdfjs-dist/legacy/build/pdf.mjs");
  });
});
