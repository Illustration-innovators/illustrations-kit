/* The source commit and repository recorded in release.json (src/source.ts,
   src/root.ts): the commit against a real git repository in a temporary
   folder, the repository through the command line. */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkSourceRepository, expectedRepositoryFromEnv, sourceCommitFor } from "../src/source.ts";
import { illustrations, LOCAL_ENV, projectCopy, SOURCE_REPOSITORY } from "./helpers.ts";
import { oneRoot } from "./sample-product.ts";

let dir = "";
let head = "";
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Pat Builder", "-c", "user.email=pat@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "illustrations-source-"));
  git("init", "--quiet");
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
  writeFileSync(join(dir, "a.txt"), "one\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "first");
  writeFileSync(join(dir, "a.txt"), "two\n");
  git("commit", "--quiet", "-am", "second");
  head = git("rev-parse", "HEAD");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the source commit", () => {
  it("is HEAD for a clean tree, locally and in CI when HEAD is GITHUB_SHA", () => {
    expect(sourceCommitFor(dir, {}).commit).toBe(head);
    expect(sourceCommitFor(dir, { GITHUB_SHA: head, GITHUB_ACTIONS: "true" }).commit).toBe(head);
  });

  it("is null in CI when HEAD is not GITHUB_SHA", () => {
    const first = git("rev-parse", "HEAD~1");
    const result = sourceCommitFor(dir, { GITHUB_SHA: first, GITHUB_ACTIONS: "true" });
    expect(result.commit).toBeNull();
    expect(result.note).toMatch(/is not GITHUB_SHA/);
  });

  it("is null, in CI too, when a tracked file changed", () => {
    writeFileSync(join(dir, "a.txt"), "changed\n");
    try {
      expect(sourceCommitFor(dir, {}).commit).toBeNull();
      expect(sourceCommitFor(dir, { GITHUB_SHA: head, GITHUB_ACTIONS: "true" }).commit).toBeNull();
    } finally {
      git("checkout", "--quiet", "--", "a.txt");
    }
  });

  it("is null, in CI too, when an untracked file appeared, but not for an ignored one", () => {
    execFileSync("mkdir", ["-p", join(dir, "node_modules", "pkg")]);
    writeFileSync(join(dir, "node_modules", "pkg", "x.js"), "x\n");
    expect(sourceCommitFor(dir, { GITHUB_SHA: head, GITHUB_ACTIONS: "true" }).commit).toBe(head);
    writeFileSync(join(dir, "new.txt"), "new\n");
    try {
      expect(sourceCommitFor(dir, { GITHUB_SHA: head, GITHUB_ACTIONS: "true" }).commit).toBeNull();
    } finally {
      rmSync(join(dir, "new.txt"));
    }
  });

  it("refuses a GITHUB_SHA that is not a full commit", () => {
    expect(() => sourceCommitFor(dir, { GITHUB_SHA: "abc" })).toThrow(/GITHUB_SHA is not a full commit/);
  });
});

describe("the source repository", () => {
  it("must be GITHUB_REPOSITORY in GitHub Actions, letter case included, and anything elsewhere", () => {
    expect(expectedRepositoryFromEnv({ GITHUB_REPOSITORY: "o/r" })).toBeUndefined();
    expect(expectedRepositoryFromEnv({ GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "o/r" })).toBe("o/r");
    expect(() => expectedRepositoryFromEnv({ GITHUB_ACTIONS: "true" })).toThrow("GITHUB_REPOSITORY is not set to <owner>/<name>");
    expect(() => checkSourceRepository("o/r", undefined)).not.toThrow();
    expect(() => checkSourceRepository("o/r", "o/r")).not.toThrow();
    expect(() => checkSourceRepository("o/R", "o/r")).toThrow(/^sourceRepository is o\/R, but this is o\/r\. Set "illustrata": \{ "sourceRepository": "o\/r" \} in package\.json/);
  });

  it("is checked by build-release and publish --check on GitHub Actions, and not locally", () => {
    const project = projectCopy(oneRoot);
    try {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Pat Builder", "-c", "user.email=pat@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: project, encoding: "utf8" }).trim();
      writeFileSync(join(project, ".gitignore"), "node_modules\ndist/\n");
      git("init", "--quiet");
      git("add", "-A");
      git("commit", "--quiet", "-m", "first");
      const actions = (repository: string) => ({ GITHUB_ACTIONS: "true", GITHUB_SHA: git("rev-parse", "HEAD"), GITHUB_RUN_NUMBER: "1", GITHUB_RUN_ID: "2", GITHUB_REPOSITORY: repository, GITHUB_REF: "refs/heads/main" });
      const wrong = /^sourceRepository is sample-org\/sample-illustrations, but this is sample-org\/other\./m;

      const refused = illustrations(project, ["build-release"], actions("sample-org/other"));
      expect(refused.status).toBe(1);
      expect(refused.stderr).toMatch(wrong);
      expect(illustrations(project, ["build-release"], LOCAL_ENV).status).toBe(0);
      expect(illustrations(project, ["build-release"], actions(SOURCE_REPOSITORY)).status).toBe(0);

      const check = (env: Record<string, string>) => illustrations(project, ["publish", "dist/releases", "--check"], env);
      expect(check(actions(SOURCE_REPOSITORY)).stdout).toMatch(/can be published/);
      expect(check(LOCAL_ENV).status).toBe(0);
      expect(check(actions("sample-org/other")).stderr).toMatch(/sourceRepository is sample-org\/sample-illustrations, but this is sample-org\/other\./);
      expect(check(actions("sample-org/other")).status).toBe(1);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});
