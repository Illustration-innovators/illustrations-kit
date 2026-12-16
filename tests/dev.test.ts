/* The Dev channel (src/channels.ts): the branch rule, which branch a
   command builds for, what a Dev build holds, and publishing one again. */

import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { channelOfRef, commandChannel, devBranchProblem, escapeRefused, markdownText, stripRefused } from "../src/channels.ts";
import { buildSummary, devSourceInfo } from "../src/cli.ts";
import { jsonText } from "../src/fixtures.ts";
import { checkExistingReleaseJson, devSummary, loadVerifiedReleases, parseCanonicalReleaseJson, publishCommand, publishReleases, sameAsLine } from "../src/publish.ts";
import { BUILD_SOURCE_PATH, buildRelease, buildSourceText, verifyReleaseDir, type BuildInfo, type BuiltRelease, type ReleaseManifest, type ReleaseSource } from "../src/release.ts";
import { mergedBranchCommit } from "../src/source.ts";
import { fakeS3 } from "./fake-s3.ts";
import { GOLDEN, GOLDEN_NEXT } from "./golden.ts";
import { illustrations, projectCopy, SOURCE_REPOSITORY } from "./helpers.ts";
import { oneKey, oneRoot, runsKey, runsRoot, sampleKey, sampleRoot } from "./sample-product.ts";

const COMMIT = "d".repeat(40);
const OTHER_COMMIT = "e".repeat(40);

/* ---------- the branch rule ---------- */

/** The shared table: the portal and the UI toolkit test the same rows. */
const ACCEPTED = ["fix-rounding", "feature/Äpfel", "a", "b".repeat(200), "mainline", "previews"];
const REFUSED: [string, RegExp][] = [
  ["refs/heads/", /a branch name is 1 to 200 characters/],
  ["refs/heads/main", /main publishes Live builds/],
  ["refs/heads/preview/next", /preview\/ branches publish channel builds/],
  ["refs/heads/preview/x", /preview\/ branches publish channel builds/],
  [`refs/heads/${"b".repeat(201)}`, /a branch name is 1 to 200 characters/],
  ["refs/heads/fix-‮rounding", /it contains a control, format \(bidirectional or zero-width\), surrogate or line or paragraph separator character/],
  ["refs/heads/fix-⁦rounding", /it contains a control, format \(bidirectional or zero-width\), surrogate or line or paragraph separator character/],
  ["refs/heads/fix-​rounding", /it contains a control, format \(bidirectional or zero-width\), surrogate or line or paragraph separator character/],
  ["refs/heads/fix-‍rounding", /it contains a control, format \(bidirectional or zero-width\), surrogate or line or paragraph separator character/],
  ["refs/heads/fix-\u0007rounding", /it contains a control, format \(bidirectional or zero-width\), surrogate or line or paragraph separator character/],
  ["refs/tags/v1", /only a branch \(refs\/heads\/<branch>\) publishes a Dev build/],
  ["refs/pull/1/merge", /only a branch \(refs\/heads\/<branch>\) publishes a Dev build/],
];

describe("the Dev branch rule", () => {
  it.each(ACCEPTED)("accepts %s", (branch) => {
    expect(devBranchProblem(`refs/heads/${branch}`)).toBeNull();
  });

  it.each(REFUSED)("refuses %j", (ref, reason) => {
    const problem = devBranchProblem(ref);
    expect(problem).toMatch(/^Branch ".*" cannot publish a Dev build: .+\. Rename the branch and push again\.$/s);
    expect(problem).toMatch(reason);
  });

  it("also refuses a lone surrogate and the line and paragraph separators, and counts string length", () => {
    for (const c of ["\uD800", "\uDC00", " ", " ", "\u0085", "﻿", "­"]) expect(devBranchProblem(`refs/heads/a${c}b`), escapeRefused(c)).toMatch(/control, format \(bidirectional or zero-width\), surrogate/);
    // An astral character is two code units of the 200.
    expect(devBranchProblem(`refs/heads/${"\u{1F600}".repeat(100)}`)).toBeNull();
    expect(devBranchProblem(`refs/heads/${"\u{1F600}".repeat(100)}b`)).toMatch(/a branch name is 1 to 200 characters/);
  });

  it("writes refused characters as \\u{hex} in its message", () => {
    expect(devBranchProblem("refs/heads/fix-‮rounding")).toBe(
      'Branch "fix-\\u{202e}rounding" cannot publish a Dev build: it contains a control, format (bidirectional or zero-width), surrogate or line or paragraph separator character. Rename the branch and push again.',
    );
    expect(devBranchProblem("refs/heads/\u0007")).toContain('"\\u{7}"');
    expect(devBranchProblem("refs/tags/v1")).toBe('Branch "refs/tags/v1" cannot publish a Dev build: only a branch (refs/heads/<branch>) publishes a Dev build. Rename the branch and push again.');
  });

  it("escapes Markdown in a branch name for the run summary", () => {
    expect(markdownText("feature/[x](y)*_<b>`")).toBe("feature\\/\\[x\\]\\(y\\)\\*\\_\\<b\\>\\`");
    expect(markdownText("feature/Äpfel")).toBe("feature\\/Äpfel");
  });
});

describe("the channel a command uses, for Dev", () => {
  const actions = (ref: string) => ({ GITHUB_ACTIONS: "true", GITHUB_REF: ref });

  it("in GitHub Actions, --channel dev builds Dev names for the run's branch", () => {
    expect(commandChannel("dev", actions("refs/heads/fix-rounding"))).toStrictEqual({ channel: "dev", source: "branch fix-rounding", publishes: true, ref: "refs/heads/fix-rounding" });
    expect(commandChannel("dev", actions("refs/heads/feature/Äpfel")).ref).toBe("refs/heads/feature/Äpfel");
    for (const [ref, reason] of REFUSED) expect(() => commandChannel("dev", actions(ref)), ref).toThrow(reason);
    expect(() => commandChannel("dev", { GITHUB_ACTIONS: "true" })).toThrow(/cannot publish a Dev build/);
    expect(() => commandChannel("dev", actions("refs/heads/x"), "y")).toThrow(/--branch is for local commands/);
  });

  it("without --channel dev, every other branch still builds plain names and does not publish, and preview/dev is no channel", () => {
    expect(commandChannel(undefined, actions("refs/heads/fix-rounding"))).toStrictEqual({ channel: null, source: "refs/heads/fix-rounding, which does not publish", publishes: false });
    expect(() => channelOfRef("refs/heads/preview/dev")).toThrow(/"dev" is the Dev channel/);
    expect(() => commandChannel("next", actions("refs/heads/fix-rounding"))).toThrow(/^--channel is for local commands/);
  });

  it("elsewhere, names its branch with --branch, and never reads the current git branch", () => {
    const local = { GITHUB_ACTIONS: "", GITHUB_REF: "refs/heads/other" };
    expect(commandChannel("dev", local, "fix-rounding")).toStrictEqual({ channel: "dev", source: "--channel dev --branch fix-rounding", publishes: true, ref: "refs/heads/fix-rounding" });
    expect(() => commandChannel("dev", local)).toThrow(/--channel dev --branch <name>/);
    expect(() => commandChannel("dev", local, "main")).toThrow(/main publishes Live builds/);
    expect(() => commandChannel("next", local, "x")).toThrow(/--branch is only for a Dev build/);
    expect(() => commandChannel(undefined, local, "x")).toThrow(/--branch is only for a Dev build/);
  });
});

describe("a Dev build's summary and source", () => {
  it("strips the characters the Dev rule refuses, and leaves other builds' summaries as they were", () => {
    const title = "Fix rounding \u{1F600} ‮evil‬ zero​width \u{1F468}‍\u{1F469}\tdone";
    expect(buildSummary(title, false)).toBe("Fix rounding \u{1F600} ‮evil‬ zero​width \u{1F468}‍\u{1F469} done");
    expect(buildSummary(title, true)).toBe("Fix rounding \u{1F600} evil zerowidth \u{1F468}\u{1F469} done");
    expect(buildSummary("Merge pull request #12 from org/fix-rounding\n\nRound ⁦half⁩ up", true)).toBe("Round half up");
    expect(buildSummary("​‮", true)).toBe("(no commit message)");
    // Cutting at 200 never leaves half of a surrogate pair.
    const cut = buildSummary(`${"a".repeat(199)}\u{1F600}`, true);
    expect(cut).toBe("a".repeat(199));
    expect(buildSummary(`${"a".repeat(199)}\u{1F600}`, false)).toHaveLength(200);
    expect(stripRefused("a\u0000b\uD800c")).toBe("abc");
  });

  it("records the run in source only for a Dev build in GitHub Actions", () => {
    const env = { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY_ID: "42", GITHUB_RUN_ID: "1001", GITHUB_RUN_ATTEMPT: "2" };
    const dev = commandChannel("dev", { GITHUB_ACTIONS: "true", GITHUB_REF: "refs/heads/fix-rounding" });
    expect(devSourceInfo(dev, env)).toStrictEqual({ channel: "dev", ref: "refs/heads/fix-rounding", repositoryId: 42, runId: "1001", runAttempt: 2 });
    expect(devSourceInfo({ channel: null, source: "", publishes: true }, env)).toBeUndefined();
    expect(devSourceInfo({ channel: "next", source: "", publishes: true }, env)).toBeUndefined();
    expect(devSourceInfo(dev, { ...env, GITHUB_ACTIONS: "" })).toBeUndefined();
    expect(() => devSourceInfo(dev, { ...env, GITHUB_REPOSITORY_ID: "" })).toThrow(/GITHUB_REPOSITORY_ID/);
  });
});

/* ---------- Dev builds ---------- */

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `dev-${name}-`));
  dirs.push(dir);
  return dir;
};

const buildOf = (n: number, runId: string, summary = "Sample build"): BuildInfo => ({ number: n, runId, builtAt: "2026-12-15T00:00:00Z", summary });
const sourceOf = (ref: string, runId: string, runAttempt = 1): ReleaseSource => ({ channel: "dev", ref, repositoryId: 42, runId, runAttempt });

/** A Dev build of a sample for a branch, as a run with this number builds it. */
const dev = (branch: string, outRoot: string, run?: { n: number; runId: string; commit?: string }, product: [string, string] = [sampleKey, sampleRoot]) => {
  const ref = `refs/heads/${branch}`;
  return buildRelease({
    repoRoot: product[1],
    productKey: product[0],
    outRoot,
    sourceRepository: SOURCE_REPOSITORY,
    sourceCommit: run?.commit ?? COMMIT,
    channel: "dev",
    ref,
    ...(run ? { build: buildOf(run.n, run.runId), source: sourceOf(ref, run.runId) } : {}),
  });
};

let plain: BuiltRelease;
let next: BuiltRelease;
let fix: BuiltRelease;
let fixAgain: BuiltRelease;
let apfel: BuiltRelease;

beforeAll(async () => {
  const base = { repoRoot: sampleRoot, productKey: sampleKey, sourceRepository: SOURCE_REPOSITORY, sourceCommit: COMMIT };
  plain = await buildRelease({ ...base, outRoot: temp("plain") });
  next = await buildRelease({ ...base, outRoot: temp("next"), channel: "next" });
  fix = await dev("fix-rounding", temp("fix"), { n: 1, runId: "1001" });
  fixAgain = await dev("fix-rounding", temp("fix-again"), { n: 2, runId: "1002", commit: OTHER_COMMIT });
  apfel = await dev("feature/Äpfel", temp("apfel"), { n: 3, runId: "1003" });
});

describe("a Dev build", () => {
  it("leaves plain and next releases as kit 0.6.0 built them", () => {
    expect(plain.manifest.releaseId).toBe(GOLDEN[sampleKey]);
    expect(next.manifest.releaseId).toBe(GOLDEN_NEXT[sampleKey]);
    for (const b of [plain, next]) {
      expect(b.manifest.files.map((f) => f.path)).not.toContain(BUILD_SOURCE_PATH);
      expect(Object.keys(b.manifest)).not.toContain("source");
    }
  });

  it("is named <clientKey>--dev--<productKey>, and names its branch in a hashed file and in source", () => {
    const m = fix.manifest;
    expect(m.definitionKey).toBe(`sample-carrier--dev--${sampleKey}`);
    expect(readFileSync(join(fix.dir, BUILD_SOURCE_PATH), "utf8")).toBe('{"version":1,"ref":"refs/heads/fix-rounding"}\n');
    expect(m.files.find((f) => f.path === BUILD_SOURCE_PATH)).toMatchObject({ contentType: "application/json", size: 46 });
    expect(m.source).toStrictEqual({ channel: "dev", ref: "refs/heads/fix-rounding", repositoryId: 42, runId: "1001", runAttempt: 1 });
    // source is the last key, after build.
    expect(Object.keys(m).slice(-2)).toStrictEqual(["build", "source"]);
    // Only the definition key and the branch file differ from next's.
    const differ = m.files.filter((f) => next.manifest.files.find((p) => p.path === f.path)?.sha256 !== f.sha256).map((f) => f.path);
    expect(differ).toStrictEqual([BUILD_SOURCE_PATH, "contract.json"]);
    expect(verifyReleaseDir(fix.dir)).toStrictEqual([]);
    expect(parseCanonicalReleaseJson(readFileSync(join(fix.dir, "release.json"), "utf8"))).toStrictEqual(m);
  });

  it("gives two branches with the same files two release IDs, and the same branch built again the same one", () => {
    expect(apfel.manifest.releaseId).not.toBe(fix.manifest.releaseId);
    expect(readFileSync(join(apfel.dir, BUILD_SOURCE_PATH), "utf8")).toBe('{"version":1,"ref":"refs/heads/feature/Äpfel"}\n');
    expect(fixAgain.manifest.releaseId).toBe(fix.manifest.releaseId);
    for (const f of fix.manifest.files) expect(readFileSync(join(fixAgain.dir, f.path)).equals(readFileSync(join(fix.dir, f.path))), f.path).toBe(true);
    // Only the run's own record differs.
    const rest = (m: ReleaseManifest) => ({ ...m, sourceCommit: null, build: null, source: null });
    expect(rest(fixAgain.manifest)).toStrictEqual(rest(fix.manifest));
    expect(fixAgain.manifest.build?.number).toBe(2);
  });

  it("is built locally without source, with the same release ID", async () => {
    const local = await dev("fix-rounding", temp("local"));
    expect(local.manifest.releaseId).toBe(fix.manifest.releaseId);
    expect(Object.keys(local.manifest)).not.toContain("source");
    expect(verifyReleaseDir(local.dir)).toStrictEqual([]);
  });

  it("needs a branch the rule accepts, and a source that agrees with it", async () => {
    const out = temp("refused");
    const base = { repoRoot: sampleRoot, productKey: sampleKey, outRoot: out, sourceRepository: SOURCE_REPOSITORY, sourceCommit: COMMIT };
    await expect(buildRelease({ ...base, channel: "dev" })).rejects.toThrow(/A Dev build needs its branch/);
    await expect(buildRelease({ ...base, channel: "next", ref: "refs/heads/x" })).rejects.toThrow(/Only a Dev build takes a branch/);
    await expect(buildRelease({ ...base, ref: "refs/heads/x" })).rejects.toThrow(/Only a Dev build takes a branch/);
    await expect(buildRelease({ ...base, channel: "dev", ref: "refs/heads/a‮b" })).rejects.toThrow('Branch "a\\u{202e}b" cannot publish a Dev build');
    await expect(buildRelease({ ...base, channel: "dev", ref: "refs/heads/x", source: sourceOf("refs/heads/y", "5") })).rejects.toThrow(/source.ref must be the branch/);
    await expect(buildRelease({ ...base, channel: "dev", ref: "refs/heads/x", build: buildOf(1, "5"), source: sourceOf("refs/heads/x", "6") })).rejects.toThrow(/source.runId must equal build.runId/);
    await expect(buildRelease({ ...base, channel: "next", source: sourceOf("refs/heads/x", "6") })).rejects.toThrow(/source is written only for a Dev build/);
  });

  it("is refused by the folder check when its branch file or source is wrong, and a plain build with either is too", () => {
    const tamper = (from: BuiltRelease, change: (dir: string, manifest: Record<string, unknown>) => void) => {
      const root = temp("tamper");
      const dir = join(root, from.manifest.definitionKey, from.manifest.releaseId);
      cpSync(from.dir, dir, { recursive: true });
      const manifest = JSON.parse(readFileSync(join(dir, "release.json"), "utf8")) as Record<string, unknown>;
      change(dir, manifest);
      writeFileSync(join(dir, "release.json"), jsonText(manifest));
      return verifyReleaseDir(dir).join("\n");
    };
    expect(tamper(fix, (_d, m) => ((m.source as Record<string, unknown>).ref = "refs/heads/other"))).toMatch(/source.ref is not the branch in assets\/build-source.json/);
    expect(tamper(fix, (_d, m) => ((m.source as Record<string, unknown>).ref = "refs/heads/main"))).toMatch(/main publishes Live builds/);
    expect(tamper(fix, (_d, m) => ((m.source as Record<string, unknown>).extra = 1))).toMatch(/source must have exactly channel, ref, repositoryId, runId, runAttempt/);
    expect(tamper(fix, (_d, m) => ((m.source as Record<string, unknown>).runId = "9"))).toMatch(/source.runId must equal build.runId/);
    expect(tamper(fix, (d) => writeFileSync(join(d, BUILD_SOURCE_PATH), '{"ref":"refs/heads/fix-rounding","version":1}\n'))).toMatch(/must be exactly/);
    expect(tamper(fix, (_d, m) => ((m.files as unknown[]) = (m.files as { path: string }[]).filter((f) => f.path !== BUILD_SOURCE_PATH)))).toMatch(/assets\/build-source.json is missing/);
    expect(tamper(plain, (_d, m) => (m.source = sourceOf("refs/heads/x", "1")))).toMatch(/source is written only for a Dev build/);
    expect(tamper(next, (d, m) => {
      cpSync(join(fix.dir, BUILD_SOURCE_PATH), join(d, BUILD_SOURCE_PATH));
      (m.files as unknown[]).push(fix.manifest.files.find((f) => f.path === BUILD_SOURCE_PATH));
    })).toMatch(/assets\/build-source.json is only for a Dev build/);
  });

  it("refuses, in a Dev build only, a file path holding --dev-- or --next--", async () => {
    for (const name of ["note--dev--x.typ", "note--next--x.typ"]) {
      const repo = projectCopy(sampleRoot);
      dirs.push(repo);
      writeFileSync(join(repo, "products", sampleKey, "documents", "illustration", name), "// a note\n");
      await expect(
        buildRelease({ repoRoot: repo, productKey: sampleKey, outRoot: temp("paths-out"), sourceRepository: SOURCE_REPOSITORY, sourceCommit: COMMIT, channel: "dev", ref: "refs/heads/x" }),
        name,
      ).rejects.toThrow(`documents/illustration/${name}: a release file's path may not hold --next-- or --dev--; rename it`);
      // Plain and next builds get no new refusal.
      for (const channel of [null, "next"]) {
        const built = await buildRelease({ repoRoot: repo, productKey: sampleKey, outRoot: temp("paths-out"), sourceRepository: SOURCE_REPOSITORY, sourceCommit: COMMIT, channel });
        expect(built.manifest.files.map((f) => f.path), `${name} ${channel}`).toContain(`documents/illustration/${name}`);
      }
    }
  });
});

/* ---------- publishing ---------- */

describe("publishing Dev builds", () => {
  const actions = (ref: string, commit: string, summaryFile: string) => ({
    GITHUB_ACTIONS: "true",
    GITHUB_REF: ref,
    GITHUB_SHA: commit,
    GITHUB_REPOSITORY: SOURCE_REPOSITORY,
    GITHUB_STEP_SUMMARY: summaryFile,
  });
  const quietly = async (run: () => Promise<void>): Promise<string[]> => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (line: string) => lines.push(line);
    try {
      await run();
    } finally {
      console.log = log;
    }
    return lines;
  };

  /** Every product of a repository with two products, as one run builds them. */
  const twoProducts = async (branch: string, run: { n: number; runId: string; commit: string }) => {
    const root = temp("two");
    await dev(branch, root, run, [runsKey, runsRoot]);
    await dev(branch, root, run, [oneKey, oneRoot]);
    return root;
  };

  it("publishes every product, then publishes the same branch again as already there, and says Same as build N", async () => {
    const s3 = fakeS3({ clientKeys: ["sample-client"] });
    const summary = join(temp("summary"), "summary.md");
    writeFileSync(summary, "");
    const first = await twoProducts("fix-rounding", { n: 1, runId: "2001", commit: COMMIT });
    const firstLines = await quietly(() => publishCommand(first, ["--bucket", s3.bucket, "--channel", "dev"], actions("refs/heads/fix-rounding", COMMIT, summary), s3.aws));
    expect(firstLines[0]).toBe("Channel: dev, names <clientKey>--dev--<productKey> for branch fix-rounding (branch fix-rounding)");
    expect(firstLines.filter((l) => l.startsWith("uploaded  release.json"))).toHaveLength(2);
    expect(firstLines).toContain(`Nothing was registered or activated. In the staging portal, open the client's Dev tool and press "Switch to branch…", or, for a client with PDF products only, open the Dev product and press "Change release", then pick fix-rounding.`);
    expect(readFileSync(summary, "utf8")).toBe(
      [
        'In the staging portal, open the client\'s Dev tool and press "Switch to branch…", or, for a client with PDF products only, open the Dev product and press "Change release", then pick fix\\-rounding.',
        "",
        "- sample\\-client\\-\\-dev\\-\\-sample\\-one: new release",
        "- sample\\-client\\-\\-dev\\-\\-sample\\-runs: new release",
        "",
      ].join("\n"),
    );

    // The next push changes nothing in either product: a new run, a new
    // commit, the same files.
    writeFileSync(summary, "");
    const second = await twoProducts("fix-rounding", { n: 2, runId: "2002", commit: OTHER_COMMIT });
    const secondLines = await quietly(() => publishCommand(second, ["--bucket", s3.bucket, "--channel", "dev"], actions("refs/heads/fix-rounding", OTHER_COMMIT, summary), s3.aws));
    expect(secondLines.filter((l) => l === "Same as build 1: nothing new to publish. In the portal, switch to branch fix-rounding and pick build 1.")).toHaveLength(2);
    expect(secondLines.some((l) => l.startsWith("uploaded "))).toBe(false);
    expect(readFileSync(summary, "utf8")).not.toMatch(/Switch to branch/);
    expect(readFileSync(summary, "utf8")).toMatch(/sample\\-runs: Same as build 1: nothing new to publish\. In the portal, switch to branch fix\\-rounding and pick build 1\.$/m);
    // The first run's release.json is the one kept.
    const key = [...s3.objects.keys()].find((k) => k.endsWith("release.json") && k.includes("sample-runs"))!;
    expect((JSON.parse(s3.objects.get(key)!.body.toString("utf8")) as ReleaseManifest).build?.number).toBe(1);

    // Another branch with the same files publishes releases of its own.
    const other = await twoProducts("feature/Äpfel", { n: 3, runId: "2003", commit: COMMIT });
    const otherLines = await quietly(() => publishCommand(other, ["--bucket", s3.bucket, "--channel", "dev"], actions("refs/heads/feature/Äpfel", COMMIT, summary), s3.aws));
    expect(otherLines.filter((l) => l.startsWith("uploaded  release.json"))).toHaveLength(2);
    expect(s3.calls.some((c) => c.startsWith("put-object definitions/sample-client--dev--sample-runs/"))).toBe(true);
  });

  it("refuses a Dev release of another branch, one without source, and Dev releases where plain names are published", async () => {
    const root = temp("refuse");
    cpSync(join(fix.dir, ".."), join(root, fix.manifest.definitionKey), { recursive: true });
    expect(loadVerifiedReleases(root, COMMIT, SOURCE_REPOSITORY, "dev", "refs/heads/fix-rounding")).toHaveLength(1);
    expect(() => loadVerifiedReleases(root, COMMIT, SOURCE_REPOSITORY, "dev", "refs/heads/feature/x")).toThrow(/is built for branch fix-rounding, but this publishes branch feature\/x/);
    expect(() => loadVerifiedReleases(root, COMMIT, SOURCE_REPOSITORY, null)).toThrow(/is built for channel dev, but this publishes plain names/);
    expect(() => loadVerifiedReleases(root, COMMIT, SOURCE_REPOSITORY, "next")).toThrow(/is built for channel dev, but this publishes channel next/);
    const local = temp("no-source");
    await dev("fix-rounding", local);
    expect(() => loadVerifiedReleases(local, COMMIT, SOURCE_REPOSITORY, "dev", "refs/heads/fix-rounding")).toThrow(/has no source in release.json\. A Dev release is built and published in GitHub Actions/);
    const summary = join(temp("summary"), "summary.md");
    await expect(publishCommand(root, ["--check", "--channel", "dev"], actions("refs/heads/main", COMMIT, summary))).rejects.toThrow(/main publishes Live builds/);
    await expect(publishCommand(root, ["--check", "--channel", "dev"], actions("refs/tags/v1", COMMIT, summary))).rejects.toThrow(/only a branch/);
    await expect(publishCommand(root, ["--check"], actions("refs/heads/fix-rounding", COMMIT, summary))).rejects.toThrow(/built for channel dev, but this publishes plain names/);
  });

  it("compares an earlier release.json without source for a Dev name only", () => {
    const stored = Buffer.from(jsonText({ ...fix.manifest, source: sourceOf("refs/heads/fix-rounding", "77", 3), build: buildOf(9, "77") }));
    expect(checkExistingReleaseJson(stored, fix.manifest).build?.number).toBe(9);
    const wrongRepository = Buffer.from(jsonText({ ...fix.manifest, sourceRepository: "other-org/other" }));
    expect(() => checkExistingReleaseJson(wrongRepository, fix.manifest)).toThrow(/already published with sourceRepository other-org\/other/);
    // A plain release with anything else different is still a conflict.
    const plainStored = Buffer.from(jsonText({ ...plain.manifest, contractVersion: "9.9" }));
    expect(() => checkExistingReleaseJson(plainStored, plain.manifest)).toThrow(/A different release.json is already published/);
  });

  it("writes the messages with the branch escaped", () => {
    expect(sameAsLine(4, "refs/heads/fix-rounding")).toBe("Same as build 4: nothing new to publish. In the portal, switch to branch fix-rounding and pick build 4.");
    expect(sameAsLine(null, "refs/heads/x")).toBe("Already published: nothing new to publish. In the portal, switch to branch x and check the commit it shows.");
    expect(devSummary([])).toBe("");
    expect(devSummary([{ definitionKey: "a--dev--b", releaseId: "0", prefix: "", uploaded: 1, alreadyThere: 0, releaseJson: "uploaded", dev: { ref: "refs/heads/[x](y)" } }])).toMatch(/pick \\\[x\\\]\\\(y\\\)\./);
  });
});

/* ---------- the command line ---------- */

describe("the command line, for Dev", () => {
  it("builds a Dev release locally with --channel dev --branch, and in GitHub Actions from the run's branch", () => {
    const repo = projectCopy(oneRoot);
    dirs.push(repo);
    const local = illustrations(repo, ["build-release", oneKey, "--out", temp("cli"), "--channel", "dev", "--branch", "fix-rounding"]);
    expect(local.stderr).toBe("");
    expect(local.stdout).toMatch(/^Channel: dev, names <clientKey>--dev--<productKey> for branch fix-rounding \(--channel dev --branch fix-rounding\)$/m);
    expect(local.stdout).toMatch(/^Built sample-client--dev--sample-one release [a-f0-9]{64}$/m);
    const ci = (ref: string) =>
      illustrations(repo, ["build-release", "--out", temp("cli-ci"), "--channel", "dev"], {
        GITHUB_ACTIONS: "true",
        GITHUB_REF: ref,
        GITHUB_SHA: "",
        GITHUB_REPOSITORY: SOURCE_REPOSITORY,
        GITHUB_RUN_NUMBER: "5",
        GITHUB_RUN_ID: "3001",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_REPOSITORY_ID: "42",
      });
    const built = ci("refs/heads/fix-rounding");
    expect(built.stderr).toBe("");
    expect(built.stdout).toMatch(/^Channel: dev, names <clientKey>--dev--<productKey> for branch fix-rounding \(branch fix-rounding\)$/m);
    const refused = ci("refs/heads/fix-‮rounding");
    expect(refused.status).toBe(1);
    expect(refused.stderr.trim()).toBe('Branch "fix-\\u{202e}rounding" cannot publish a Dev build: it contains a control, format (bidirectional or zero-width), surrogate or line or paragraph separator character. Rename the branch and push again.');
    expect(ci("refs/heads/main").stderr).toMatch(/main publishes Live builds/);
  });
});

/* ---------- which branch a main build came from ---------- */

describe("the merged branch's commit", () => {
  it("is the second parent of a two-parent merge, and null otherwise", () => {
    const dir = temp("merge");
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Sample Builder", "-c", "user.email=builder@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();
    git("init", "--quiet", "-b", "main");
    git("commit", "--quiet", "--allow-empty", "-m", "first");
    const first = git("rev-parse", "HEAD");
    git("checkout", "--quiet", "-b", "fix-rounding");
    git("commit", "--quiet", "--allow-empty", "-m", "fix");
    const fixCommit = git("rev-parse", "HEAD");
    git("checkout", "--quiet", "main");
    git("commit", "--quiet", "--allow-empty", "-m", "other work");
    git("merge", "--quiet", "--no-ff", "-m", "Merge fix-rounding", "fix-rounding");
    expect(mergedBranchCommit(dir, git("rev-parse", "HEAD"))).toBe(fixCommit);
    expect(mergedBranchCommit(dir, first)).toBeNull();
    expect(mergedBranchCommit(dir, fixCommit)).toBeNull();
    expect(mergedBranchCommit(dir, "not a commit")).toBeNull();
  });
});
