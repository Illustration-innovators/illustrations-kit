/* Finding the project (src/root.ts): from where the command runs, or
   --root; never from where the kit is. */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findProjectRoot, projectRootAt, sourceRepositoryOf } from "../src/root.ts";
import { illustrations, kitRoot } from "./helpers.ts";

let dir = "";
let root = "";
const deep = () => join(root, "products", "a-one", "tests");
beforeAll(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "illustrations-root-")));
  root = join(dir, "client");
  mkdirSync(deep(), { recursive: true });
  // A package.json of something larger above, and one of a product's own below.
  writeFileSync(join(dir, "package.json"), '{ "name": "workspace" }');
  writeFileSync(join(root, "package.json"), '{ "illustrata": { "sourceRepository": "o/client" } }');
  writeFileSync(join(root, "products", "a-one", "package.json"), '{ "type": "module" }');
  symlinkSync(root, join(dir, "link"), "dir");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the project root", () => {
  it("is the nearest folder, at or above, whose package.json names the repository", () => {
    expect(findProjectRoot(root)).toBe(root);
    expect(findProjectRoot(deep())).toBe(root);
    expect(findProjectRoot(pathToFileURL(join(deep(), "helpers.ts")).href)).toBe(root);
    expect(sourceRepositoryOf(root)).toBe("o/client");
  });

  it("is a real path, also when reached through a link", () => {
    expect(findProjectRoot(join(dir, "link", "products"))).toBe(root);
    expect(projectRootAt(join(dir, "link"))).toBe(root);
  });

  it("is not guessed: none above, or a --root that is not one, is refused", () => {
    expect(() => findProjectRoot(dir)).toThrow(/is not in an illustrations repository: no package\.json there or above it has "illustrata"/);
    expect(() => projectRootAt(join(root, "products"))).toThrow(/its package\.json needs "illustrata"/);
    expect(() => projectRootAt(join(dir, "nowhere"))).toThrow(/there is no such folder/);
    const inKit = illustrations(kitRoot, ["build-release"]);
    expect(inKit.status).toBe(1);
    expect(inKit.stderr).toMatch(/is not in an illustrations repository/);
  });

  it("needs a repository written as <owner>/<name>", () => {
    writeFileSync(join(dir, "package.json"), '{ "illustrata": { "sourceRepository": "client" } }');
    expect(() => sourceRepositoryOf(dir)).toThrow('package.json needs "illustrata": { "sourceRepository": "<owner>/<name>" }');
  });
});
