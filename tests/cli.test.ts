/* How the command line is written everywhere, and what it loads before it
   knows the command (src/cli.ts). The publish job can ask for AWS credentials, so what it runs
   (build-release --skip-design-print, publish) must not load an npm package
   it does not need. */

import { readdirSync, readFileSync, statSync } from "node:fs";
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

/* "illustrations" on npm is not this kit. Where the kit is not installed,
   npx without --no-install downloads and runs whatever has that name. */
describe("every command run through npx", () => {
  // What the package ships (dist/ holds every message), and what people and
  // agents read in this repository.
  const places = ["bin", "dist", "docs", "scripts", "typst", "README.md", "CHANGELOG.md", "AGENTS.md", "package.json", ".github", ".changeset"];
  const files = (path: string): string[] => (statSync(join(kitRoot, path)).isDirectory() ? readdirSync(join(kitRoot, path)).flatMap((name) => files(join(path, name))) : [path]);
  /** npx and then one of the commands, with no --no-install between them, also
   *  across a line break in a comment, a document or a list of arguments. */
  const unsafe = /\bnpx\b(?:[\s#*/"'`,[\]]|--(?!no-install\b)[\w-]+|-\w\b)*(?:illustrations|illustrata-\w+|vitest|tsx|tsc|changeset)\b/g;

  it("has --no-install", () => {
    const found = places.flatMap(files).flatMap((file) => [...readFileSync(join(kitRoot, file), "utf8").matchAll(unsafe)].map((m) => `${file}: ${m[0]}`));
    expect(found).toStrictEqual([]);
  });

  it("is found by this check when it has not", () => {
    for (const text of ["npx illustrations sync", "npx\n# illustrations sync", "npx -y illustrations", "npx --yes illustrations", '"npx", ["illustrations", "sync"]', "npx vitest run"]) expect(text.match(unsafe), text).toHaveLength(1);
    for (const text of ["npx --no-install illustrations sync", "npx --no-install\n   illustrations", '"npx", ["--no-install", "illustrations", "sync"]', "npx npm@11 install"]) expect(text.match(unsafe), text).toBeNull();
  });
});
