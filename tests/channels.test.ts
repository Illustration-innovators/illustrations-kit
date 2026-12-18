/* Release channels (src/channels.ts): the names, which channel a command
   uses, and what a channel build holds and is checked for. */

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  channelOfRef,
  channelProblem,
  CHANNEL_PATTERN,
  commandChannel,
  definitionKeyChannel,
  definitionKeyFor,
  KNOWN_CHANNELS,
  PREVIEW_CHANNELS,
} from "../src/channels.ts";
import { jsonText } from "../src/fixtures.ts";
import { loadVerifiedRelease, loadVerifiedReleases, parseCanonicalReleaseJson, publishCommand, publishReleases } from "../src/publish.ts";
import { buildRelease, verifyReleaseDir, type BuiltRelease } from "../src/release.ts";
import { fakeS3 } from "./fake-s3.ts";
import { GOLDEN } from "./golden.ts";
import { SOURCE_REPOSITORY } from "./helpers.ts";
import { runsKey, runsRoot, sampleKey, sampleRoot } from "./sample-product.ts";

const COMMIT = "c".repeat(40);

describe("channel names", () => {
  it("knows only the portal's channels", () => {
    expect(KNOWN_CHANNELS).toStrictEqual(["next", "dev"]);
    expect(Object.isFrozen(KNOWN_CHANNELS)).toBe(true);
    // Dev publishes from other branches, never from preview/dev.
    expect(PREVIEW_CHANNELS).toStrictEqual(["next"]);
    expect(Object.isFrozen(PREVIEW_CHANNELS)).toBe(true);
    // The portal's grammar.
    expect(CHANNEL_PATTERN.source).toBe("^[a-z][a-z0-9]{0,15}$");
  });

  it.each([
    ["next", null],
    ["main", /"main" is not a channel: main publishes plain names/],
    ["beta", /"beta" is not a known release channel \(known: next, dev\)/],
    ["beta2", /not a known release channel/],
    ["Next", /is not a channel name/],
    ["2next", /is not a channel name/],
    ["ne-xt", /is not a channel name/],
    ["ne_xt", /is not a channel name/],
    ["next/x", /is not a channel name/],
    ["", /is not a channel name/],
    ["a".repeat(17), /is not a channel name/],
  ])("%j", (channel, expected) => {
    const problem = channelProblem(channel);
    if (expected === null) expect(problem).toBeNull();
    else expect(problem).toMatch(expected);
  });

  it("writes the channel after the client key, and nothing on main", () => {
    expect(definitionKeyFor("acme", "fixed-annuity")).toBe("acme--fixed-annuity");
    expect(definitionKeyFor("acme", "fixed-annuity", null)).toBe("acme--fixed-annuity");
    expect(definitionKeyFor("acme-life", "fixed-annuity", "next")).toBe("acme-life--next--fixed-annuity");
    expect(() => definitionKeyFor("acme", "myga", "beta")).toThrow(/not a known release channel/);
    expect(() => definitionKeyFor("acme", "myga", "main")).toThrow(/"main" is not a channel/);
  });

  it("reads a definition key against its plain client and product keys", () => {
    expect(definitionKeyChannel("acme--myga", "acme", "myga")).toStrictEqual({ channel: null });
    expect(definitionKeyChannel("acme--next--myga", "acme", "myga")).toStrictEqual({ channel: "next" });
    expect(definitionKeyChannel("acme--beta--myga", "acme", "myga")).toStrictEqual({ problem: expect.stringMatching(/^definitionKey acme--beta--myga: "beta" is not a known release channel/) });
    expect(definitionKeyChannel("acme--main--myga", "acme", "myga")).toStrictEqual({ problem: expect.stringMatching(/"main" is not a channel/) });
    const neither = { problem: "definitionKey is not <clientKey>--<productKey> or <clientKey>--<channel>--<productKey>" };
    // The suffix form, another client, a nested or empty channel, not text.
    for (const key of ["acme--myga--next", "other--next--myga", "acme--next--x--myga", "acme----myga", "acme--Next--myga", "acme--myga-x", 7]) {
      expect(definitionKeyChannel(key, "acme", "myga"), String(key)).toStrictEqual(neither);
    }
  });
});

describe("the channel of a run's branch", () => {
  it.each([
    ["refs/heads/main", { channel: null, publishes: true }],
    ["refs/heads/preview/next", { channel: "next", publishes: true }],
    ["refs/heads/feature/x", { channel: null, publishes: false }],
    ["refs/heads/preview", { channel: null, publishes: false }],
    ["refs/heads/previewnext", { channel: null, publishes: false }],
    ["refs/heads/mainline", { channel: null, publishes: false }],
    ["refs/heads/staging", { channel: null, publishes: false }],
    ["refs/tags/v1.0.0", { channel: null, publishes: false }],
    ["refs/tags/preview/next", { channel: null, publishes: false }],
    ["refs/pull/12/merge", { channel: null, publishes: false }],
  ])("%s", (ref, expected) => {
    expect(channelOfRef(ref)).toStrictEqual({ ref, ...expected });
  });

  it.each([
    ["refs/heads/preview/beta", /This run is for refs\/heads\/preview\/beta\. A preview branch is preview\/<channel>, and "beta" is not a known release channel/],
    ["refs/heads/preview/main", /"main" is not a channel/],
    ["refs/heads/preview/Next", /is not a channel name/],
    ["refs/heads/preview/next/x", /"next\/x" is not a channel name/],
    ["refs/heads/preview/", /"" is not a channel name/],
  ])("refuses %s", (ref, message) => {
    expect(() => channelOfRef(ref)).toThrow(message);
  });
});

describe("the channel a command uses", () => {
  const actions = (ref: string | undefined) => ({ GITHUB_ACTIONS: "true", ...(ref === undefined ? {} : { GITHUB_REF: ref }) });

  it("in GitHub Actions, is the branch's, whatever the current git branch", () => {
    expect(commandChannel(undefined, actions("refs/heads/main"))).toStrictEqual({ channel: null, source: "branch main", publishes: true });
    expect(commandChannel(undefined, actions("refs/heads/preview/next"))).toStrictEqual({ channel: "next", source: "branch preview/next", publishes: true });
    expect(commandChannel(undefined, actions("refs/pull/3/merge"))).toStrictEqual({ channel: null, source: "refs/pull/3/merge, which does not publish", publishes: false });
    expect(() => commandChannel(undefined, actions("refs/heads/preview/beta"))).toThrow(/not a known release channel/);
  });

  it("in GitHub Actions, refuses --channel and a missing GITHUB_REF", () => {
    expect(() => commandChannel("next", actions("refs/heads/preview/next"))).toThrow(/^--channel is for local commands\. In GitHub Actions the channel comes from the branch the run is on \(GITHUB_REF\)/);
    expect(() => commandChannel("next", actions("refs/heads/main"))).toThrow(/--channel is for local commands/);
    expect(() => commandChannel(undefined, actions(undefined))).toThrow("GITHUB_REF is not set to a ref");
    expect(() => commandChannel(undefined, actions(""))).toThrow("GITHUB_REF is not set to a ref");
  });

  it("elsewhere, is --channel, or plain names without it, and never reads GITHUB_REF", () => {
    const local = { GITHUB_ACTIONS: "", GITHUB_REF: "refs/heads/preview/next" };
    expect(commandChannel(undefined, local)).toStrictEqual({ channel: null, source: "no --channel", publishes: true });
    expect(commandChannel("next", local)).toStrictEqual({ channel: "next", source: "--channel next", publishes: true });
    expect(() => commandChannel("beta", local)).toThrow(/not a known release channel/);
    expect(() => commandChannel("main", local)).toThrow(/"main" is not a channel/);
  });
});

/* ---------- a channel build ---------- */

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `channels-${name}-`));
  dirs.push(dir);
  return dir;
};

let plain: BuiltRelease;
let next: BuiltRelease;
let runsNext: BuiltRelease;
let mixedRoot = "";
let nextRoot = "";

beforeAll(async () => {
  const build = (productKey: string, repoRoot: string, outRoot: string, channel?: string | null) =>
    buildRelease({ repoRoot, productKey, outRoot, sourceRepository: SOURCE_REPOSITORY, sourceCommit: COMMIT, channel });
  mixedRoot = temp("mixed");
  nextRoot = temp("next");
  plain = await build(sampleKey, sampleRoot, mixedRoot);
  next = await build(sampleKey, sampleRoot, nextRoot, "next");
  runsNext = await build(runsKey, runsRoot, nextRoot, "next");
  cpSync(nextRoot, mixedRoot, { recursive: true });
});

describe("a channel build", () => {
  it("leaves main's release unchanged", () => {
    expect(plain.manifest.definitionKey).toBe(`sample-carrier--${sampleKey}`);
    expect(plain.manifest.releaseId).toBe(GOLDEN[sampleKey]);
  });

  it("carries the channel in definitionKey only, and so in contract.json, the folder and the release ID", () => {
    const m = next.manifest;
    expect(m.definitionKey).toBe(`sample-carrier--next--${sampleKey}`);
    expect([m.clientKey, m.productKey]).toStrictEqual([plain.manifest.clientKey, plain.manifest.productKey]);
    expect(Object.keys(m)).toStrictEqual(Object.keys(plain.manifest));
    expect(next.dir).toBe(join(nextRoot, `sample-carrier--next--${sampleKey}`, m.releaseId));
    expect(m.releaseId).not.toBe(plain.manifest.releaseId);
    expect(runsNext.manifest.definitionKey).toBe(`${runsNext.manifest.clientKey}--next--${runsKey}`);
    expect(runsNext.manifest.releaseId).not.toBe(GOLDEN[runsKey]);
    // Only contract.json differs, and only in definitionKey.
    const differ = m.files.filter((f) => plain.manifest.files.find((p) => p.path === f.path)?.sha256 !== f.sha256).map((f) => f.path);
    expect(differ).toStrictEqual(["contract.json"]);
    const contract = (b: BuiltRelease) => JSON.parse(readFileSync(join(b.dir, "contract.json"), "utf8")) as Record<string, unknown>;
    expect(contract(next).definitionKey).toBe(m.definitionKey);
    expect({ ...contract(next), definitionKey: null }).toStrictEqual({ ...contract(plain), definitionKey: null });
    const rest = (b: BuiltRelease) => ({ ...b.manifest, definitionKey: null, files: null, releaseId: null });
    expect(rest(next)).toStrictEqual(rest(plain));
    expect(next.logicCode).toBe(plain.logicCode);
  });

  it("verifies, and is canonical for the publisher", () => {
    expect(verifyReleaseDir(next.dir)).toStrictEqual([]);
    expect(verifyReleaseDir(runsNext.dir)).toStrictEqual([]);
    expect(parseCanonicalReleaseJson(readFileSync(join(next.dir, "release.json"), "utf8")).definitionKey).toBe(next.manifest.definitionKey);
  });

  it("is refused for a channel the kit does not know, or main", async () => {
    for (const channel of ["beta", "main", "Next"]) {
      await expect(buildRelease({ repoRoot: sampleRoot, productKey: sampleKey, outRoot: temp("refused"), sourceRepository: SOURCE_REPOSITORY, sourceCommit: COMMIT, channel }), channel).rejects.toThrow(/channel/);
    }
  });

  it("is refused by the folder check and the publisher when its definitionKey names an unknown channel or another form", () => {
    for (const [key, message] of [
      [`sample-carrier--beta--${sampleKey}`, /definitionKey sample-carrier--beta--sample-document: "beta" is not a known release channel/],
      [`sample-carrier--${sampleKey}--next`, /definitionKey is not <clientKey>--<productKey> or <clientKey>--<channel>--<productKey>/],
    ] as const) {
      const root = temp("bad-key");
      const dir = join(root, key, next.manifest.releaseId);
      cpSync(next.dir, dir, { recursive: true });
      const manifest = JSON.parse(readFileSync(join(dir, "release.json"), "utf8")) as Record<string, unknown>;
      writeFileSync(join(dir, "release.json"), jsonText({ ...manifest, definitionKey: key }));
      expect(verifyReleaseDir(dir).join("\n"), key).toMatch(message);
      expect(() => loadVerifiedRelease(dir), key).toThrow(message);
    }
  });
});

describe("publishing a channel build", () => {
  it("checks every release against the expected channel", () => {
    expect(loadVerifiedReleases(nextRoot, COMMIT, SOURCE_REPOSITORY, "next").map((r) => r.manifest.definitionKey)).toStrictEqual([`sample-carrier--next--${sampleKey}`, runsNext.manifest.definitionKey].sort());
    expect(() => loadVerifiedReleases(nextRoot, COMMIT, SOURCE_REPOSITORY, null)).toThrow(/sample-carrier--next--sample-document is built for channel next, but this publishes plain names \(main\)/);
    // A root with main's and the channel's releases is refused either way.
    expect(() => loadVerifiedReleases(mixedRoot, COMMIT, SOURCE_REPOSITORY, "next")).toThrow(/is built for plain names \(main\), but this publishes channel next/);
    expect(() => loadVerifiedReleases(mixedRoot, COMMIT, SOURCE_REPOSITORY, null)).toThrow(/is built for channel next, but this publishes plain names/);
    // Not checked when no channel is expected.
    expect(loadVerifiedReleases(mixedRoot, COMMIT, SOURCE_REPOSITORY)).toHaveLength(3);
  });

  it("uploads under definitions/<clientKey>--<channel>--<productKey>/<releaseId>/", () => {
    const s3 = fakeS3({ clientKeys: ["sample-carrier", "sample-client"] });
    const results = publishReleases({ releaseDir: nextRoot, bucket: s3.bucket, aws: s3.aws, log: () => {}, expectedChannel: "next" });
    expect(results.map((r) => r.prefix)).toStrictEqual(
      [next, runsNext].map((b) => `definitions/${b.manifest.definitionKey}/${b.manifest.releaseId}/`).sort(),
    );
    expect(() => publishReleases({ releaseDir: nextRoot, bucket: s3.bucket, aws: s3.aws, log: () => {}, expectedChannel: null })).toThrow(/built for channel next/);
  });

  it("the command takes the channel from the branch in GitHub Actions and from --channel elsewhere", async () => {
    const lines: string[] = [];
    const log = console.log;
    console.log = (line: string) => lines.push(line);
    try {
      const actions = (ref: string) => ({ GITHUB_ACTIONS: "true", GITHUB_SHA: COMMIT, GITHUB_REPOSITORY: SOURCE_REPOSITORY, GITHUB_REF: ref });
      await publishCommand(nextRoot, ["--check"], actions("refs/heads/preview/next"));
      expect(lines[0]).toBe("Channel: next, names <clientKey>--next--<productKey> (branch preview/next)");
      await expect(publishCommand(nextRoot, ["--check"], actions("refs/heads/main"))).rejects.toThrow(/built for channel next, but this publishes plain names/);
      await expect(publishCommand(nextRoot, ["--check"], actions("refs/heads/preview/beta"))).rejects.toThrow(/not a known release channel/);
      await expect(publishCommand(nextRoot, ["--check", "--channel", "next"], actions("refs/heads/preview/next"))).rejects.toThrow(/--channel is for local commands/);
      // A pull request's run checks plain names and never publishes.
      await expect(publishCommand(nextRoot, ["--check"], actions("refs/pull/4/merge"))).rejects.toThrow(/built for channel next, but this publishes plain names/);
      const plainRoot = temp("plain-only");
      cpSync(join(mixedRoot, plain.manifest.definitionKey), join(plainRoot, plain.manifest.definitionKey), { recursive: true });
      for (const ref of ["refs/pull/4/merge", "refs/tags/v1.0.0", "refs/heads/feature/x"]) {
        lines.length = 0;
        await publishCommand(plainRoot, ["--check"], actions(ref));
        expect(lines[1], ref).toBe(`${plain.manifest.definitionKey} release ${plain.manifest.releaseId} can be published (source commit ${COMMIT}) (this ref does not publish).`);
      }
      lines.length = 0;
      await publishCommand(plainRoot, ["--check"], actions("refs/heads/main"));
      expect(lines[1]).toBe(`${plain.manifest.definitionKey} release ${plain.manifest.releaseId} can be published (source commit ${COMMIT}).`);
      await expect(publishCommand(mixedRoot, ["--bucket", "a-bucket"], actions("refs/pull/4/merge"))).rejects.toThrow("Not publishing: only main and preview/<channel> publish, and this is refs/pull/4/merge, which does not publish");
      await expect(publishCommand(nextRoot, ["--bucket", "a-bucket"], actions("refs/tags/v1.0.0"))).rejects.toThrow(/^Not publishing/);
      lines.length = 0;
      const local = { GITHUB_ACTIONS: "", GITHUB_REF: "" };
      await publishCommand(nextRoot, ["--check", "--channel", "next"], local);
      expect(lines.filter((l) => / can be published/.test(l))).toHaveLength(2);
      await expect(publishCommand(nextRoot, ["--check"], local)).rejects.toThrow(/built for channel next, but this publishes plain names/);
      await expect(publishCommand(nextRoot, ["--check", "--channel"], local)).rejects.toThrow("--channel needs a value");
    } finally {
      console.log = log;
    }
  });
});
