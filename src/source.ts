/* Where a release is built from: its commit and its repository
   (release.json "sourceCommit" and "sourceRepository").

   The commit is HEAD only when the working tree is exactly that commit:
   `git status --porcelain --untracked-files=all` is empty (ignored files
   such as node_modules/ and dist/ do not count). In GitHub
   Actions HEAD must also equal GITHUB_SHA, the commit the run is for.
   Anything else gives null, and the publisher refuses a release whose
   sourceCommit is null. So a release built after something changed the
   checkout (an install, a test, a dependency's code) is never labelled with
   the run's commit.

   The repository is package.json's illustrata.sourceRepository. It is in
   release.json and in no hashed file, and release.json can be written only
   once, so a release published with the wrong repository cannot be
   corrected without changing what the release holds. In GitHub Actions the
   build and the publisher therefore refuse one that is not the repository
   the run is for (GITHUB_REPOSITORY), exactly. */

import { execFileSync } from "node:child_process";

const COMMIT = /^[a-f0-9]{40}$/;

export interface SourceCommit {
  commit: string | null;
  note: string;
}

export function git(repoRoot: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

export function sourceCommitFor(repoRoot: string, env: NodeJS.ProcessEnv = process.env): SourceCommit {
  const fromCi = env.GITHUB_SHA || undefined;
  if (fromCi !== undefined && !COMMIT.test(fromCi)) throw new Error("GITHUB_SHA is not a full commit");
  const head = git(repoRoot, ["rev-parse", "--verify", "HEAD"]);
  if (!head) return { commit: null, note: "no commit yet: sourceCommit is null; do not publish this release" };
  if (fromCi !== undefined && head !== fromCi) {
    return { commit: null, note: `HEAD ${head} is not GITHUB_SHA ${fromCi}: sourceCommit is null; this release is not published` };
  }
  const status = git(repoRoot, ["status", "--porcelain", "--untracked-files=all"]);
  if (status === null) return { commit: null, note: "git status failed: sourceCommit is null; do not publish this release" };
  if (status) return { commit: null, note: "uncommitted or untracked changes: sourceCommit is null; do not publish this release" };
  return { commit: head, note: `source commit ${head}${fromCi ? " (HEAD, equal to GITHUB_SHA, clean tree)" : ""}` };
}

/** The repository a release must name. In GitHub Actions it is
 *  GITHUB_REPOSITORY and must be set; elsewhere there is none to compare
 *  with. */
export function expectedRepositoryFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.GITHUB_ACTIONS !== "true") return undefined;
  const repository = env.GITHUB_REPOSITORY ?? "";
  if (!/^[^/\s]+\/[^/\s]+$/.test(repository)) throw new Error("GITHUB_REPOSITORY is not set to <owner>/<name>");
  return repository;
}

/** Refuses a source repository that is not the expected one (letter case
 *  included, as the portal compares it). */
export function checkSourceRepository(sourceRepository: string, expected: string | undefined): void {
  if (expected === undefined || sourceRepository === expected) return;
  throw new Error(
    `sourceRepository is ${sourceRepository}, but this is ${expected}. Set "illustrata": { "sourceRepository": "${expected}" } in package.json: release.json is written once, so a release published with the wrong repository cannot be corrected.`,
  );
}

/** For a later "which branch did this main build come from": the merged
 *  branch's commit, the second parent of `commit` when it is a merge of
 *  exactly two parents; null for any other commit, and in a shallow clone,
 *  where git shows the cut-off commit with no parents (the publish job
 *  fetches the full history). Information only.
 *
 *  Not written into release.json yet: the portal refuses keys it does not
 *  know at the top level of a definition release.json (src/release.ts,
 *  above MANIFEST_KEYS_1). The agreed field is an optional top-level
 *  mergedFrom: { commit: <40 hex>, ref?: "refs/heads/<branch>" } on a main
 *  build, opt-in, never in source, build or a hashed file; the portal must
 *  list it among its allowed keys, and leave it out when an earlier
 *  release.json is compared, before the kit writes it. */
export function mergedBranchCommit(repoRoot: string, commit: string): string | null {
  if (!COMMIT.test(commit)) return null;
  const line = git(repoRoot, ["rev-list", "--parents", "-n", "1", commit]);
  const ids = line ? line.split(/\s+/) : [];
  return ids.length === 3 && ids[0] === commit && COMMIT.test(ids[2]!) ? ids[2]! : null;
}
