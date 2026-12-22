/* Publishing a release, against an in-memory bucket with the staging
   bucket's rules (tests/fake-s3.ts). */

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { jsonText } from "../src/fixtures.ts";
import { CACHE_CONTROL, expectedCommitFromEnv, findReleaseDir, findReleaseDirs, loadVerifiedRelease, loadVerifiedReleases, parseCanonicalReleaseJson, publishCommand, publishRelease, publishReleases } from "../src/publish.ts";
import { buildRelease, type ReleaseManifest } from "../src/release.ts";
import { fakeS3 } from "./fake-s3.ts";
import { projectCopy, SOURCE_REPOSITORY } from "./helpers.ts";
import { runsKey, runsRoot, sampleKey, sampleRoot } from "./sample-product.ts";

const COMMIT = "a".repeat(40);
const OTHER_COMMIT = "b".repeat(40);

let builtRoot = "";
let builtNull = "";
let work = "";
let definitionKey = "";
let releaseId = "";

beforeAll(async () => {
  builtRoot = mkdtempSync(join(tmpdir(), "publish-test-built-"));
  builtNull = mkdtempSync(join(tmpdir(), "publish-test-null-"));
  const build = { number: 7, runId: "1234567", builtAt: "2026-11-17T00:00:00Z", summary: "Sample build" };
  const built = await buildRelease({ repoRoot: sampleRoot, productKey: sampleKey, outRoot: builtRoot, sourceRepository: SOURCE_REPOSITORY, sourceCommit: COMMIT, build });
  await buildRelease({ repoRoot: sampleRoot, productKey: sampleKey, outRoot: builtNull, sourceRepository: SOURCE_REPOSITORY, sourceCommit: null });
  definitionKey = built.manifest.definitionKey;
  releaseId = built.manifest.releaseId;
});

afterAll(() => {
  for (const d of [builtRoot, builtNull]) rmSync(d, { recursive: true, force: true });
});

let s3: ReturnType<typeof fakeS3>;
beforeEach(() => {
  if (work) rmSync(work, { recursive: true, force: true });
  work = mkdtempSync(join(tmpdir(), "publish-test-work-"));
  cpSync(builtRoot, work, { recursive: true });
  s3 = fakeS3();
});
afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

const releaseDir = () => join(work, definitionKey, releaseId);
const prefix = () => `definitions/${definitionKey}/${releaseId}/`;
const manifestOf = (dir: string) => JSON.parse(readFileSync(join(dir, "release.json"), "utf8")) as ReleaseManifest;
const publish = (dir = work, extra: Partial<Parameters<typeof publishRelease>[0]> = {}) =>
  publishRelease({ releaseDir: dir, bucket: s3.bucket, aws: s3.aws, log: () => {}, ...extra });

describe("publishing a release", () => {
  it("uploads every file once with a checksum, then release.json last, and reads release.json back", () => {
    const manifest = manifestOf(releaseDir());
    const result = publish();
    expect(result).toMatchObject({ definitionKey, releaseId, uploaded: manifest.files.length, alreadyThere: 0, releaseJson: "uploaded" });

    const puts = s3.calls.filter((c) => c.startsWith("put-object"));
    expect(puts).toStrictEqual([...manifest.files.map((f) => `put-object ${prefix()}${f.path}`), `put-object ${prefix()}release.json`]);
    // Each upload is checked; release.json is also read back.
    expect(s3.calls.filter((c) => c.startsWith("head-object"))).toHaveLength(manifest.files.length + 1);
    expect(s3.calls.at(-1)).toBe(`get-object ${prefix()}release.json`);
    // Never a list call.
    expect(s3.calls.every((c) => /^(put|head|get)-object /.test(c))).toBe(true);

    for (const f of manifest.files) {
      const stored = s3.objects.get(prefix() + f.path)!;
      expect(stored.body.equals(readFileSync(join(releaseDir(), ...f.path.split("/"))))).toBe(true);
      expect(stored.contentType).toBe(f.contentType);
      expect(stored.cacheControl).toBe(CACHE_CONTROL);
    }
    const storedJson = s3.objects.get(`${prefix()}release.json`)!;
    expect(storedJson.body.equals(readFileSync(join(releaseDir(), "release.json")))).toBe(true);
    expect(storedJson.contentType).toBe("application/json");
  });

  it("accepts the release folder itself as well as the releases root", () => {
    expect(findReleaseDir(work)).toBe(releaseDir());
    expect(findReleaseDir(releaseDir())).toBe(releaseDir());
    expect(publish(releaseDir()).releaseJson).toBe("uploaded");
  });

  it("treats a repeat publish of the same release as done", () => {
    publish();
    const before = new Map(s3.objects);
    s3.calls.length = 0;
    const again = publish();
    expect(again).toMatchObject({ uploaded: 0, alreadyThere: manifestOf(releaseDir()).files.length, releaseJson: "already-published" });
    expect(s3.objects).toStrictEqual(before);
  });

  it("accepts a release.json already published for the same files by another run", () => {
    // Same files, so the same release ID; another commit and run built it.
    const manifest = manifestOf(releaseDir());
    const earlier = { ...manifest, sourceCommit: OTHER_COMMIT, build: { number: 3, runId: "999", builtAt: "2026-11-16T00:00:00Z", summary: "Earlier build" } };
    s3.seed(`${prefix()}release.json`, Buffer.from(jsonText(earlier)), "application/json");
    const result = publish();
    expect(result.releaseJson).toBe("already-published");
    expect(s3.objects.get(`${prefix()}release.json`)!.body.toString()).toBe(jsonText(earlier));
  });

  it("reports the stored Live build after a revert, without replacing its metadata", async () => {
    const earlier = { ...manifestOf(releaseDir()), sourceCommit: OTHER_COMMIT, build: { number: 3, runId: "999", builtAt: "2026-11-16T00:00:00Z", summary: "Earlier build" } };
    const key = `${prefix()}release.json`;
    const project = projectCopy(sampleRoot);
    const summary = join(work, "summary.md");
    const send = (dir: string) => publishCommand(dir, ["--bucket", s3.bucket], { GITHUB_STEP_SUMMARY: summary }, s3.aws);
    try {
      const build = () => buildRelease({ repoRoot: project, productKey: sampleKey, outRoot: join(work, "other"), sourceRepository: SOURCE_REPOSITORY, sourceCommit: OTHER_COMMIT, build: earlier.build! });
      const a = await build();
      expect(a.manifest.releaseId).toBe(releaseId);
      await send(a.dir);
      await send(a.dir);
      const source = join(project, "products", sampleKey, "documents", "illustration", "main.typ");
      writeFileSync(source, readFileSync(source, "utf8") + "\n// another revision\n");
      const b = await build();
      expect(b.manifest.releaseId).not.toBe(releaseId);
      await send(b.dir);
      await send(releaseDir());
      const lines = readFileSync(summary, "utf8").trim().split("\n");
      expect(lines).toHaveLength(4);
      expect(lines[0]).toContain("Published");
      expect(lines[1]).toContain("Reused");
      expect(lines[2]).toContain(b.manifest.releaseId);
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
    const message = readFileSync(summary, "utf8").trim().split("\n").at(-1)!;
    expect(message).toContain("Reused");
    expect(message).toContain(releaseId);
    expect(message).toContain("build 3");
    expect(message).not.toContain("build 7");
    expect(s3.objects.get(key)!.body.toString()).toBe(jsonText(earlier));
  });

  it("fails when a different release.json is already published for the release ID", () => {
    const manifest = manifestOf(releaseDir());
    const other = { ...manifest, contractVersion: "9.9" };
    s3.seed(`${prefix()}release.json`, Buffer.from(jsonText(other)), "application/json");
    expect(() => publish()).toThrow(/different release\.json is already published/);
  });

  it("fails hard when a different object is already at a key, and does not write release.json", () => {
    s3.seed(`${prefix()}logic.mjs`, Buffer.from("export default {};\n"), "text/javascript");
    expect(() => publish()).toThrow(/logic\.mjs already holds a different object/);
    expect(s3.objects.get(`${prefix()}logic.mjs`)!.body.toString()).toBe("export default {};\n");
    expect(s3.objects.has(`${prefix()}release.json`)).toBe(false);
  });

  it("fails when the stored object has the same size but other bytes", () => {
    const bytes = readFileSync(join(releaseDir(), "contract.json"));
    const changed = Buffer.from(bytes);
    changed[changed.length - 2] = changed[changed.length - 2] === 0x20 ? 0x21 : 0x20;
    s3.seed(`${prefix()}contract.json`, changed, "application/json");
    expect(() => publish()).toThrow(/contract\.json already holds a different object \(SHA-256/);
  });

  it("refuses a release whose sourceCommit is null, before any request", () => {
    expect(() => publish(builtNull)).toThrow(/sourceCommit is null/);
    expect(s3.calls).toStrictEqual([]);
  });

  it("refuses, in CI, a release built from another commit", () => {
    expect(() => publish(work, { expectedCommit: OTHER_COMMIT })).toThrow(/built from a{40}, not from the commit being built/);
    expect(s3.calls).toStrictEqual([]);
    expect(publish(work, { expectedCommit: COMMIT }).releaseJson).toBe("uploaded");
  });

  it("refuses, in CI, a release that names another repository, before any request", () => {
    expect(() => publish(work, { expectedRepository: "sample-org/other" })).toThrow(/sourceRepository is sample-org\/sample-illustrations, but this is sample-org\/other/);
    expect(() => publishReleases({ releaseDir: work, bucket: s3.bucket, aws: s3.aws, log: () => {}, expectedRepository: "Sample-Org/sample-illustrations" })).toThrow(/but this is Sample-Org\/sample-illustrations/);
    expect(s3.calls).toStrictEqual([]);
    expect(publish(work, { expectedRepository: SOURCE_REPOSITORY }).releaseJson).toBe("uploaded");
  });

  it("says so when the release ID is already published under another repository's name", () => {
    const earlier = { ...manifestOf(releaseDir()), sourceRepository: "sample-org/template" };
    s3.seed(`${prefix()}release.json`, Buffer.from(jsonText(earlier)), "application/json");
    expect(() => publish()).toThrow(/already published with sourceRepository sample-org\/template, not sample-org\/sample-illustrations\. release\.json cannot be replaced/);
  });

  it("refuses a tampered file before any upload", () => {
    const target = join(releaseDir(), "logic.mjs");
    writeFileSync(target, `${readFileSync(target, "utf8")}// changed\n`);
    expect(() => publish()).toThrow(/does not verify[\s\S]*logic\.mjs/);
    expect(s3.calls).toStrictEqual([]);
  });

  it("refuses an extra file in the folder before any upload", () => {
    writeFileSync(join(releaseDir(), "extra.json"), "{}\n");
    expect(() => publish()).toThrow(/^The release folder does not verify:\nextra\.json: on disk but not in release\.json$/);
    expect(s3.calls).toStrictEqual([]);
  });

  it("refuses a release.json whose keys are out of order, before any upload", () => {
    const path = join(releaseDir(), "release.json");
    const { kind, schemaVersion, ...rest } = manifestOf(releaseDir());
    writeFileSync(path, jsonText({ kind, schemaVersion, ...rest }));
    expect(() => publish()).toThrow(/not in canonical form/);
    expect(s3.calls).toStrictEqual([]);
  });

  it("refuses a file entry whose keys are out of order", () => {
    const m = manifestOf(releaseDir());
    const files = m.files.map(({ path, sha256, size, contentType }) => ({ sha256, path, size, contentType }));
    expect(() => parseCanonicalReleaseJson(jsonText({ ...m, files }))).toThrow(/not in canonical form/);
  });

  it("refuses a release ID that does not match the file list", () => {
    const path = join(releaseDir(), "release.json");
    const m = manifestOf(releaseDir());
    writeFileSync(path, jsonText({ ...m, files: m.files.map((f) => (f.path === "contract.json" ? { ...f, size: f.size + 1 } : f)) }));
    expect(() => publish()).toThrow(/does not verify/);
    expect(s3.calls).toStrictEqual([]);
  });

  it("refuses a path that leaves the folder", () => {
    const m = manifestOf(releaseDir());
    expect(() => parseCanonicalReleaseJson(jsonText({ ...m, files: [{ path: "../x.json", sha256: "0".repeat(64), size: 1, contentType: "application/json" }] }))).toThrow(/invalid path/);
  });

  it("refuses a folder not named after the definition key", () => {
    const moved = join(work, "other-key");
    cpSync(join(work, definitionKey), moved, { recursive: true });
    expect(() => loadVerifiedRelease(join(moved, releaseId))).toThrow(/inside a folder named/);
  });

  it("leaves release.json absent when it fails half-way, and a re-run completes", () => {
    const count = manifestOf(releaseDir()).files.length;
    s3.failOnPut(5);
    expect(() => publish()).toThrow(/upload failed/);
    expect(s3.objects.has(`${prefix()}release.json`)).toBe(false);
    expect(s3.objects.size).toBe(4);

    s3.failOnPut(undefined);
    const result = publish();
    expect(result).toMatchObject({ uploaded: count - 4, alreadyThere: 4, releaseJson: "uploaded" });
    expect(s3.objects.size).toBe(count + 1);
  });

  it("treats a 403 when reading back as a failure, never as done", () => {
    const aws: typeof s3.aws = (args) => {
      if (args[1] === "head-object") return s3.aws([...args.slice(0, args.indexOf("--key") + 1), "definitions/not-ours--x/y", ...args.slice(args.indexOf("--key") + 2)]);
      return s3.aws(args);
    };
    expect(() => publish(work, { aws })).toThrow(/\(403\): it is missing, or this role may not read it/);
    expect(s3.objects.has(`${prefix()}release.json`)).toBe(false);
  });

  it("reports an upload outside the role's client keys as refused", () => {
    s3 = fakeS3({ clientKeys: ["another-client"] });
    expect(() => publish()).toThrow(/upload refused \(403\)/);
    expect(s3.objects.size).toBe(0);
  });

  it("requires a bucket name", () => {
    expect(() => publishRelease({ releaseDir: work, bucket: "", aws: s3.aws })).toThrow(/bucket name is required/);
  });
});

describe("the expected commit", () => {
  it("is GITHUB_SHA in GitHub Actions and nothing elsewhere", () => {
    expect(expectedCommitFromEnv({ GITHUB_ACTIONS: "true", GITHUB_SHA: COMMIT })).toBe(COMMIT);
    expect(() => expectedCommitFromEnv({ GITHUB_ACTIONS: "true" })).toThrow(/GITHUB_SHA/);
    expect(expectedCommitFromEnv({ GITHUB_SHA: COMMIT })).toBeUndefined();
  });
});

describe("publishing a root with several releases", () => {
  // The contract 1 document sample and the contract 2 sample, built into one
  // root as the publish job builds every product into one folder.
  let multiRoot = "";
  let runsId = "";
  const runsDefinitionKey = "sample-client--sample-runs";
  beforeAll(async () => {
    multiRoot = mkdtempSync(join(tmpdir(), "publish-test-multi-"));
    cpSync(builtRoot, multiRoot, { recursive: true });
    const built = await buildRelease({ repoRoot: runsRoot, productKey: runsKey, outRoot: multiRoot, sourceRepository: SOURCE_REPOSITORY, sourceCommit: COMMIT });
    runsId = built.manifest.releaseId;
  });
  afterAll(() => rmSync(multiRoot, { recursive: true, force: true }));

  let root = "";
  beforeEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = mkdtempSync(join(tmpdir(), "publish-test-multi-work-"));
    cpSync(multiRoot, root, { recursive: true });
    s3 = fakeS3({ clientKeys: ["sample-carrier", "sample-client"] });
  });
  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  const documentPrefix = () => `definitions/${definitionKey}/${releaseId}/`;
  const runsPrefix = () => `definitions/${runsDefinitionKey}/${runsId}/`;
  const publishAll = (extra: Partial<Parameters<typeof publishReleases>[0]> = {}) =>
    publishReleases({ releaseDir: root, bucket: s3.bucket, aws: s3.aws, log: () => {}, ...extra });

  it("finds every release, by definition key", () => {
    expect(findReleaseDirs(root)).toStrictEqual([join(root, definitionKey, releaseId), join(root, runsDefinitionKey, runsId)]);
    expect(() => findReleaseDir(root)).toThrow(/holds 2 releases; expected exactly one/);
    expect(loadVerifiedReleases(root).map((r) => r.manifest.schemaVersion)).toStrictEqual([1, 2]);
  });

  it("publishes each release, each with its release.json last", () => {
    const results = publishAll();
    expect(results.map((r) => [r.definitionKey, r.releaseJson])).toStrictEqual([[definitionKey, "uploaded"], [runsDefinitionKey, "uploaded"]]);
    const puts = s3.calls.filter((c) => c.startsWith("put-object ")).map((c) => c.slice("put-object ".length));
    const documentPuts = puts.filter((k) => k.startsWith(documentPrefix()));
    const runsPuts = puts.filter((k) => k.startsWith(runsPrefix()));
    expect(documentPuts.at(-1)).toBe(`${documentPrefix()}release.json`);
    expect(runsPuts.at(-1)).toBe(`${runsPrefix()}release.json`);
    // One release at a time: the second starts after the first's release.json.
    expect(puts.indexOf(`${documentPrefix()}release.json`)).toBeLessThan(puts.indexOf(runsPuts[0]!));
    expect(puts).toHaveLength(documentPuts.length + runsPuts.length);
    expect(s3.objects.get(`${runsPrefix()}release.json`)!.body.equals(readFileSync(join(root, runsDefinitionKey, runsId, "release.json")))).toBe(true);
  });

  it("skips a release already in the bucket with the same contents and publishes the other", () => {
    publishRelease({ releaseDir: join(root, definitionKey, releaseId), bucket: s3.bucket, aws: s3.aws, log: () => {} });
    const before = new Map(s3.objects);
    const results = publishAll();
    expect(results[0]).toMatchObject({ definitionKey, uploaded: 0, releaseJson: "already-published" });
    expect(results[1]).toMatchObject({ definitionKey: runsDefinitionKey, alreadyThere: 0, releaseJson: "uploaded" });
    for (const [key, object] of before) expect(s3.objects.get(key)).toStrictEqual(object);
  });

  it("checks every release before the first upload", () => {
    const target = join(root, runsDefinitionKey, runsId, "logic.mjs");
    writeFileSync(target, `${readFileSync(target, "utf8")}// changed\n`);
    expect(() => publishAll()).toThrow(new RegExp(`${runsId}: The release folder does not verify`));
    expect(s3.calls).toStrictEqual([]);
  });

  it("fails the run, and says what was and was not published, when a later release fails", () => {
    s3 = fakeS3({ clientKeys: ["sample-carrier"] });
    let error: Error | undefined;
    try {
      publishAll();
    } catch (e) {
      error = e as Error;
    }
    expect(error?.message.split("\n")).toStrictEqual([
      `Publishing stopped at ${runsDefinitionKey} release ${runsId}: ${runsPrefix()}contract.json: upload refused (403). main's role may write only under definitions/<its client keys>--* and no channel's names, a preview channel's role only under definitions/<its client keys>--<channel>--*; check the client key, the branch and the role.`,
      `Did not finish: ${runsDefinitionKey} release ${runsId}. Files it uploaded stay in the bucket; until its release.json is there the portal cannot register it. Re-run (the same commit, while it is its branch's head) to finish it.`,
      `Published completely: ${definitionKey} release ${releaseId}.`,
      "Not started: none.",
    ]);
    expect(s3.objects.has(`${documentPrefix()}release.json`)).toBe(true);
  });

  it("fails the run, and names the releases not started, when the first release stops half-way", () => {
    s3.failOnPut(3);
    expect(() => publishAll()).toThrow(new RegExp(`Did not finish: ${definitionKey} release ${releaseId}[\\s\\S]*Published completely: none\\.\\nNot started: ${runsDefinitionKey} release ${runsId}\\.$`));
    expect(s3.objects.has(`${documentPrefix()}release.json`)).toBe(false);
    expect([...s3.objects.keys()].some((k) => k.startsWith(runsPrefix()))).toBe(false);
    s3.failOnPut(undefined);
    expect(publishAll().map((r) => r.releaseJson)).toStrictEqual(["uploaded", "uploaded"]);
  });

  it("refuses a definition key folder holding two releases, and a stray file in the root", () => {
    cpSync(join(root, runsDefinitionKey, runsId), join(root, runsDefinitionKey, "0".repeat(64)), { recursive: true });
    expect(() => findReleaseDirs(root)).toThrow(/must hold exactly one release folder/);
    rmSync(join(root, runsDefinitionKey, "0".repeat(64)), { recursive: true });
    writeFileSync(join(root, "notes.json"), "{}\n");
    expect(() => findReleaseDirs(root)).toThrow(/only <definitionKey>\/<releaseId>\/ folders/);
    expect(() => publishAll()).toThrow();
    expect(s3.calls).toStrictEqual([]);
  });
});
