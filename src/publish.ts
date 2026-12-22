import { publicationWriter } from "./publication.ts";
/* Publishing releases to the staging definitions bucket.

   illustrations publish <releaseDir | releasesRoot> --bucket <bucket>
   illustrations publish <releaseDir | releasesRoot> --check

   In GitHub Actions both refuse a release whose source commit is not the
   run's commit, or whose source repository is not the run's repository.

   Both also refuse a release of another channel than the command's
   (src/channels.ts): in GitHub Actions the channel of the run's branch
   (main: plain names; preview/<channel>: that channel's; --channel dev:
   Dev names for the run's branch), elsewhere --channel (plain names
   without it; --channel dev --branch <name>). In GitHub Actions publishing
   to the bucket runs only on main, a preview branch of a known channel, or,
   with --channel dev, a branch the Dev rule accepts.

   A Dev release must be built for the command's branch (its
   assets/build-source.json and its release.json source), and must carry
   a source, which only a build in GitHub Actions writes. Publishing one
   that is already there says "Same as build <N>"; a new one writes what
   to do next to the run's summary (GITHUB_STEP_SUMMARY).

   A releases root holds one <definitionKey>/<releaseId>/ folder per
   product (the build writes one per product). Every release in it is
   checked before the first upload; then each is published in turn, by
   definition key, each with its own release.json last. If one fails, the
   run stops and fails, and says which releases were published completely,
   which one did not finish and which were not started.

   The method is the client SDK's (client-sdk/lib/publish.mjs), copied, not
   imported: every file is a single conditional put (If-None-Match "*") with a
   SHA-256 checksum, each upload is checked afterwards, and release.json goes
   last as the marker that the release is complete. An object that is already
   there is accepted only when its checksum, size and content type match.

   The bucket's rules this code works to (the staging stack's README):
   - writes under definitions/ must carry If-None-Match "*"; nothing can be
     overwritten or deleted, and multipart uploads are refused;
   - main's publishing role may read and write only under
     definitions/<clientKey>--* and not under any channel's names; a
     preview channel's role only under definitions/<clientKey>--<channel>--*.
     Neither can list;
   - because the role cannot list, reading a missing object answers 403, not
     404. So this code never reads first to find out whether an object
     exists: it writes, and only a "PreconditionFailed" answer means the
     object is already there. A 403 is always a failure.

   S3 is reached through the aws command line, as the SDK does. GitHub's
   runners have it, it picks up the role from configure-aws-credentials, and
   it keeps the AWS SDK and its dependency tree out of the kit. The
   command runner is injectable so the tests can use an in-memory bucket. */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { jsonText } from "./fixtures.ts";
import { sortedTable } from "./output-names.ts";
import { sortedResponseData } from "./response-data.ts";
import { contentTypeFor, manifestVersionProblems, RELEASE_PATH, releaseBranchRef, verifyReleaseDir, type ReleaseManifest, type ReleaseManifest1, type ReleaseManifest2, type ReleaseSource } from "./release.ts";
import { isObject } from "./json.ts";
import { checkSourceRepository, expectedRepositoryFromEnv } from "./source.ts";
import { channelLine, commandChannel, definitionKeyChannel, DEV_CHANNEL, devBranchOf, escapeRefused, markdownText } from "./channels.ts";

/** Cache header on every object. Objects never change once written. */
export const CACHE_CONTROL = "private, max-age=31536000, immutable";

/** Largest release.json the publisher will read back. */
const MAX_RELEASE_JSON_BYTES = 1_000_000;

const HEX64 = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;
const KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/* ---------- re-verifying the folder ---------- */

function exactKeys(where: string, v: unknown, keys: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!isObject(v)) throw new Error(`${where} must be an object`);
  for (const k of keys) if (!Object.hasOwn(v, k)) throw new Error(`${where} is missing "${k}"`);
  for (const k of Object.keys(v)) if (!keys.includes(k) && !optional.includes(k)) throw new Error(`${where} has an unknown key "${k}"`);
  return v;
}

const TOP_KEYS = [
  "schemaVersion",
  "kind",
  "definitionKey",
  "clientKey",
  "productKey",
  "contractVersion",
  "runtime",
  "operations",
  "documents",
  "constants",
  "derivations",
  "sourceRepository",
  "sourceCommit",
  "files",
  "releaseId",
] as const;

/** schemaVersion 2: version 1's keys with services and serviceOrder after runtime. */
const TOP_KEYS_2 = [...TOP_KEYS.slice(0, TOP_KEYS.indexOf("runtime") + 1), "services", "serviceOrder", ...TOP_KEYS.slice(TOP_KEYS.indexOf("runtime") + 1)] as const;

const nameList = (where: string, v: unknown): string[] => {
  if (!Array.isArray(v) || !v.every((s) => typeof s === "string")) throw new Error(`${where} must be a list of names`);
  return [...(v as string[])];
};

/** An operation's or service's outputNames, copied with its keys sorted,
 *  or nothing when it has none. manifestVersionProblems has already checked
 *  the table (src/output-names.ts), unsorted keys included, so a file
 *  whose keys are out of order is also not canonical here. */
function namesCopy(o: Record<string, unknown>): { outputNames?: Record<string, string> } {
  if (!Object.hasOwn(o, "outputNames")) return {};
  return { outputNames: sortedTable(o.outputNames as Record<string, string>) };
}

/** An operation's responseData, copied with its keys sorted, or nothing
 *  when it has none. manifestVersionProblems has already checked the table
 *  (src/response-data.ts), unsorted keys included. */
function dataCopy(o: Record<string, unknown>): { responseData?: Record<string, string> } {
  if (!Object.hasOwn(o, "responseData")) return {};
  return { responseData: sortedResponseData(o.responseData as Record<string, string>) };
}

/** Checks the shape of a parsed release.json, schemaVersion 1 or 2, and
 *  returns a copy with every key in the order docs/FORMAT.md fixes. Comparing
 *  jsonText of the copy with the file's bytes checks the key order
 *  everywhere. For schemaVersion 2 the copy lists services and runs in the
 *  order of serviceOrder and runOrder (the declared order is those lists,
 *  never the key order of what was read), so a file whose objects are in
 *  another order is not canonical. */
export function canonicalManifest(raw: unknown): ReleaseManifest {
  const version = isObject(raw) ? raw.schemaVersion : undefined;
  if (version !== 1 && version !== 2) throw new Error("release.json: schemaVersion must be 1 or 2");
  const m = exactKeys("release.json", raw, version === 2 ? TOP_KEYS_2 : TOP_KEYS, ["build", "source"]);
  const versionProblems = manifestVersionProblems(m);
  if (versionProblems.length) throw new Error(versionProblems.join("\n"));
  if (m.kind !== "product-definition") throw new Error('release.json: kind must be "product-definition"');
  for (const k of ["clientKey", "productKey"] as const) {
    if (typeof m[k] !== "string" || !KEY.test(m[k])) throw new Error(`release.json: ${k} is not a valid key`);
  }
  const key = definitionKeyChannel(m.definitionKey, m.clientKey, m.productKey);
  if ("problem" in key) throw new Error(`release.json: ${key.problem}`);
  if (typeof m.contractVersion !== "string" || !/^\d+\.\d+$/.test(m.contractVersion)) throw new Error("release.json: contractVersion must look like 1.0");
  exactKeys("release.json runtime", m.runtime, ["contract"]);

  if (!isObject(m.operations)) throw new Error("release.json operations must be an object");
  const operations1: ReleaseManifest1["operations"] = {};
  const operations2: ReleaseManifest2["operations"] = {};
  const services: ReleaseManifest2["services"] = {};
  if (version === 1) {
    for (const [name, op] of Object.entries(m.operations)) {
      const o1 = exactKeys(`operation ${name}`, op, ["workbook"], ["outputNames", "responseData"]);
      const workbook = exactKeys(`operation ${name}.workbook`, o1.workbook, ["inputs", "outputs"]);
      operations1[name] = {
        workbook: { inputs: nameList(`operation ${name}: workbook inputs`, workbook.inputs), outputs: nameList(`operation ${name}: workbook outputs`, workbook.outputs) },
        ...namesCopy(o1),
        ...dataCopy(o1),
      };
    }
  } else {
    if (!isObject(m.services)) throw new Error("release.json services must be an object");
    // manifestVersionProblems has checked that serviceOrder and each
    // runOrder name exactly the keys of their objects.
    for (const name of m.serviceOrder as string[]) {
      const s = exactKeys(`service ${name}`, m.services[name], ["label", "workbook"], ["outputNames"]);
      const workbook = exactKeys(`service ${name}.workbook`, s.workbook, ["inputs", "outputs"]);
      services[name] = {
        label: s.label as string,
        workbook: { inputs: nameList(`service ${name}: workbook inputs`, workbook.inputs), outputs: nameList(`service ${name}: workbook outputs`, workbook.outputs) },
        ...namesCopy(s),
      };
    }
    for (const [name, op] of Object.entries(m.operations)) {
      const o2 = exactKeys(`operation ${name}`, op, ["runs", "runOrder"], ["responseData"]);
      const runs = o2.runs;
      if (!isObject(runs)) throw new Error(`operation ${name}: runs must be an object`);
      const runOrder = nameList(`operation ${name}: runOrder`, o2.runOrder);
      const out: Record<string, { service: string; label: string }> = {};
      for (const run of runOrder) {
        const o = exactKeys(`operation ${name} run ${run}`, runs[run], ["service", "label"]);
        out[run] = { service: o.service as string, label: o.label as string };
      }
      operations2[name] = { runs: out, runOrder, ...dataCopy(o2) };
    }
  }

  if (!isObject(m.documents)) throw new Error("release.json documents must be an object");
  const documents: ReleaseManifest["documents"] = {};
  for (const [name, doc] of Object.entries(m.documents)) {
    const d = exactKeys(`document ${name}`, doc, ["entry", "engine", "engineVersion"]);
    if (typeof d.entry !== "string" || typeof d.engine !== "string" || typeof d.engineVersion !== "string") throw new Error(`document ${name}: entry, engine and engineVersion must be text`);
    documents[name] = { entry: d.entry, engine: d.engine, engineVersion: d.engineVersion };
  }

  if (!Array.isArray(m.constants) || !Array.isArray(m.derivations)) throw new Error("release.json: constants and derivations must be lists");
  const text = (where: string, v: unknown): string => {
    if (typeof v !== "string") throw new Error(`${where} must be text`);
    return v;
  };
  const constants = m.constants.map((c, i) => {
    const o = exactKeys(`constants[${i}]`, c, ["name", "value", "reason"]);
    return { name: text(`constants[${i}].name`, o.name), value: o.value, reason: text(`constants[${i}].reason`, o.reason) };
  });
  const derivations = m.derivations.map((d, i) => {
    const o = exactKeys(`derivations[${i}]`, d, ["name", "rule", "reason"]);
    return { name: text(`derivations[${i}].name`, o.name), rule: text(`derivations[${i}].rule`, o.rule), reason: text(`derivations[${i}].reason`, o.reason) };
  });

  if (typeof m.sourceRepository !== "string") throw new Error("release.json: sourceRepository must be text");
  if (m.sourceCommit !== null && (typeof m.sourceCommit !== "string" || !COMMIT.test(m.sourceCommit))) throw new Error("release.json: sourceCommit must be 40 lower-case hex characters or null");
  if (!Array.isArray(m.files)) throw new Error("release.json: files must be a list");
  const files = m.files.map((f, i) => {
    const o = exactKeys(`files[${i}]`, f, ["path", "sha256", "size", "contentType"]);
    const path = o.path;
    if (typeof path !== "string" || !RELEASE_PATH.test(path) || path.split("/").some((p) => p === "." || p === "..") || path === "release.json") {
      throw new Error(`files[${i}]: invalid path ${JSON.stringify(path)}`);
    }
    if (typeof o.sha256 !== "string" || !HEX64.test(o.sha256)) throw new Error(`${path}: sha256 must be 64 lower-case hex characters`);
    if (typeof o.size !== "number" || !Number.isSafeInteger(o.size) || o.size < 0) throw new Error(`${path}: size must be a whole number`);
    if (o.contentType !== contentTypeFor(path)) throw new Error(`${path}: content type ${String(o.contentType)} is wrong`);
    return { path, sha256: o.sha256, size: o.size, contentType: o.contentType };
  });
  if (typeof m.releaseId !== "string" || !HEX64.test(m.releaseId)) throw new Error("release.json: releaseId must be 64 lower-case hex characters");

  const head = {
    kind: "product-definition" as const,
    definitionKey: m.definitionKey as string,
    clientKey: m.clientKey as string,
    productKey: m.productKey as string,
    contractVersion: m.contractVersion,
  };
  const tail = {
    documents,
    constants,
    derivations,
    sourceRepository: m.sourceRepository,
    sourceCommit: m.sourceCommit as string | null,
    files,
    releaseId: m.releaseId,
  };
  const out: ReleaseManifest =
    version === 1
      ? { schemaVersion: 1, ...head, runtime: { contract: 1 }, operations: operations1, ...tail }
      : { schemaVersion: 2, ...head, runtime: { contract: 2 }, services, serviceOrder: [...(m.serviceOrder as string[])], operations: operations2, ...tail };
  if (Object.hasOwn(m, "build")) {
    const b = exactKeys("release.json build", m.build, ["number", "runId", "builtAt", "summary"]);
    if (!Number.isSafeInteger(b.number) || typeof b.runId !== "string" || typeof b.builtAt !== "string" || typeof b.summary !== "string") throw new Error("release.json: build has a wrong type");
    out.build = { number: b.number as number, runId: b.runId, builtAt: b.builtAt, summary: b.summary };
  }
  // A Dev build's source; manifestVersionProblems has checked it.
  if (Object.hasOwn(m, "source")) {
    const s = m.source as ReleaseSource;
    out.source = { channel: s.channel, ref: s.ref, repositoryId: s.repositoryId, runId: s.runId, runAttempt: s.runAttempt };
  }
  return out;
}

/** Parses release.json text and checks that it is exactly the canonical
 *  form: the shape, the key order, two-space indent and a trailing newline. */
export function parseCanonicalReleaseJson(text: string): ReleaseManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("release.json is not JSON");
  }
  const manifest = canonicalManifest(raw);
  if (jsonText(manifest) !== text) throw new Error("release.json is not in canonical form (key order, indent or trailing newline)");
  return manifest;
}

export interface VerifiedRelease {
  dir: string;
  manifest: ReleaseManifest;
  /** The exact bytes of release.json, as they will be uploaded. */
  releaseJson: Buffer;
}

/** Finds the release folders: the folder itself when it holds
 *  release.json, or every <definitionKey>/<releaseId>/ folder of a releases
 *  root. A root must hold at least one definition key folder and nothing
 *  else (names starting with "." aside), and each definition key folder
 *  exactly one release folder: two releases of one product in one run would
 *  mean one of them is stale. Sorted by definition key. */
export function findReleaseDirs(path: string): string[] {
  const target = resolve(path);
  if (!existsSync(target) || !statSync(target).isDirectory()) throw new Error(`${target} is not a folder`);
  if (existsSync(join(target, "release.json"))) return [target];
  const visible = (dir: string) => readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith("."));
  const keys = visible(target).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (keys.length === 0 || keys.some((k) => !k.isDirectory())) {
    throw new Error(`${target} must hold release.json, or only <definitionKey>/<releaseId>/ folders (at least one)`);
  }
  return keys.map((k) => {
    const keyDir = join(target, k.name);
    const ids = visible(keyDir);
    if (ids.length !== 1 || !ids[0]!.isDirectory()) throw new Error(`${keyDir} must hold exactly one release folder (holds ${ids.map((e) => e.name).join(", ") || "nothing"})`);
    return join(keyDir, ids[0]!.name);
  });
}

/** The one release folder at path: the folder itself, or a releases root
 *  holding exactly one release. */
export function findReleaseDir(path: string): string {
  const dirs = findReleaseDirs(path);
  if (dirs.length !== 1) throw new Error(`${resolve(path)} holds ${dirs.length} releases; expected exactly one`);
  return dirs[0]!;
}

/** Re-reads a release folder in full before anything is uploaded: the
 *  canonical release.json, every file's size and SHA-256, the release ID,
 *  the folder names, the source commit, the source repository and, when
 *  expectedChannel is given, the channel (null: plain names). For the Dev
 *  channel also the branch, expectedRef (refs/heads/<branch>), which a Dev
 *  release names in its build-source file and its source. Throws on the
 *  first problem. */
export function loadVerifiedRelease(path: string, expectedCommit?: string, expectedRepository?: string, expectedChannel?: string | null, expectedRef?: string): VerifiedRelease {
  return verifyOne(findReleaseDir(path), expectedCommit, expectedRepository, expectedChannel, expectedRef);
}

/** loadVerifiedRelease for every release under path (findReleaseDirs).
 *  Throws, naming the release, on the first problem in any of them, so
 *  nothing is uploaded unless all of them pass. */
export function loadVerifiedReleases(path: string, expectedCommit?: string, expectedRepository?: string, expectedChannel?: string | null, expectedRef?: string): VerifiedRelease[] {
  return findReleaseDirs(path).map((dir) => {
    try {
      return verifyOne(dir, expectedCommit, expectedRepository, expectedChannel, expectedRef);
    } catch (error) {
      throw new Error(`${dir}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

/** The channel a verified manifest's definitionKey names; null for plain. */
export function manifestChannel(manifest: Pick<ReleaseManifest, "definitionKey" | "clientKey" | "productKey">): string | null {
  const key = definitionKeyChannel(manifest.definitionKey, manifest.clientKey, manifest.productKey);
  if ("problem" in key) throw new Error(key.problem);
  return key.channel;
}

function verifyOne(dir: string, expectedCommit?: string, expectedRepository?: string, expectedChannel?: string | null, expectedRef?: string): VerifiedRelease {
  const releaseJson = readFileSync(join(dir, "release.json"));
  const manifest = parseCanonicalReleaseJson(releaseJson.toString("utf8"));
  // verifyReleaseDir joins paths from release.json; canonicalManifest has
  // already refused any path with a "." or ".." segment.
  const problems = verifyReleaseDir(dir);
  if (problems.length) throw new Error(`The release folder does not verify:\n${problems.join("\n")}`);
  if (basename(dir) !== manifest.releaseId) throw new Error("The release folder's name is not its release ID");
  if (basename(dirname(dir)) !== manifest.definitionKey) throw new Error(`The release folder must be inside a folder named ${manifest.definitionKey}`);
  for (const doc of Object.values(manifest.documents)) {
    if (!manifest.files.some((f) => f.path === doc.entry)) throw new Error(`document entry ${doc.entry} is not in the file list`);
  }
  if (manifest.sourceCommit === null) {
    throw new Error("sourceCommit is null: the release was built with uncommitted changes or no commit, and is not published. Commit, then build it again.");
  }
  if (expectedCommit !== undefined && manifest.sourceCommit !== expectedCommit) {
    throw new Error(`The release was built from ${manifest.sourceCommit}, not from the commit being built (${expectedCommit})`);
  }
  checkSourceRepository(manifest.sourceRepository, expectedRepository);
  if (expectedChannel !== undefined) {
    const channel = manifestChannel(manifest);
    if (channel !== expectedChannel) {
      const what = (c: string | null) => (c === null ? "plain names (main)" : `channel ${c}`);
      throw new Error(`${manifest.definitionKey} is built for ${what(channel)}, but this publishes ${what(expectedChannel)}. Build it again for the same channel`);
    }
  }
  if (manifestChannel(manifest) === DEV_CHANNEL) {
    // verifyReleaseDir has checked that the build-source file and the
    // source name one branch.
    const ref = releaseBranchRef(dir, manifest)!;
    if (expectedRef !== undefined && ref !== expectedRef) {
      throw new Error(`${manifest.definitionKey} is built for branch ${escapeRefused(devBranchOf(ref))}, but this publishes branch ${escapeRefused(devBranchOf(expectedRef))}. Build it again on this branch`);
    }
    if (manifest.source === undefined) {
      throw new Error(`${manifest.definitionKey} has no source in release.json. A Dev release is built and published in GitHub Actions, which records the run it came from; build it there`);
    }
  }
  return { dir, manifest, releaseJson };
}

/* ---------- talking to S3 ---------- */

/** Runs one aws command and returns its standard output. On failure it
 *  throws an error whose `stderr` holds the command's error text. */
export type AwsCli = (args: string[]) => string;

export const awsCli: AwsCli = (args) => execFileSync("aws", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 });

/** The S3 error code from an aws command failure, for example
 *  "PreconditionFailed", "AccessDenied" or "403". */
export function awsErrorCode(error: unknown): string {
  const stderr = (error as { stderr?: unknown })?.stderr;
  const text = Buffer.isBuffer(stderr) ? stderr.toString("utf8") : typeof stderr === "string" ? stderr : "";
  return /An error occurred \(([^)]+)\)/.exec(text)?.[1] ?? "";
}

function describeFailure(error: unknown): string {
  const code = awsErrorCode(error);
  if (code) return code;
  return error instanceof Error ? error.message : String(error);
}

const base64Sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("base64");

interface StoredObject {
  ContentLength?: unknown;
  ContentType?: unknown;
  ChecksumSHA256?: unknown;
}

function headObject(aws: AwsCli, bucket: string, key: string): StoredObject {
  let out: string;
  try {
    out = aws(["s3api", "head-object", "--bucket", bucket, "--key", key, "--checksum-mode", "ENABLED", "--output", "json"]);
  } catch (error) {
    const code = awsErrorCode(error);
    if (code === "403" || code === "AccessDenied" || code === "Forbidden") {
      // The role cannot list, so S3 answers 403 for a missing object as well
      // as for one the role may not read. Neither can be treated as done.
      throw new Error(`Cannot read ${key} back (403): it is missing, or this role may not read it`);
    }
    throw new Error(`Cannot read ${key} back: ${describeFailure(error)}`);
  }
  return JSON.parse(out) as StoredObject;
}

type PutResult = "uploaded" | "already-there";

/** One conditional put. Returns whether it wrote the object or found one
 *  already at the key. Any other failure throws. */
function putOnce(aws: AwsCli, bucket: string, key: string, file: string, contentType: string, checksum: string): PutResult {
  try {
    aws([
      "s3api",
      "put-object",
      "--bucket",
      bucket,
      "--key",
      key,
      "--body",
      file,
      "--content-type",
      contentType,
      "--cache-control",
      CACHE_CONTROL,
      "--checksum-sha256",
      checksum,
      "--if-none-match",
      "*",
      "--output",
      "json",
    ]);
    return "uploaded";
  } catch (error) {
    const code = awsErrorCode(error);
    if (code === "PreconditionFailed" || code === "412") return "already-there";
    if (code === "ConditionalRequestConflict" || code === "409") {
      throw new Error(`${key}: another upload to the same key is in progress. Wait for it, then publish again.`);
    }
    if (code === "AccessDenied" || code === "403") {
      throw new Error(`${key}: upload refused (403). main's role may write only under definitions/<its client keys>--* and no channel's names, a preview channel's role only under definitions/<its client keys>--<channel>--*; check the client key, the branch and the role.`);
    }
    throw new Error(`${key}: upload failed: ${describeFailure(error)}`);
  }
}

function checkStored(key: string, stored: StoredObject, expected: { checksum: string; size: number; contentType: string }, result: PutResult) {
  const problems: string[] = [];
  if (stored.ChecksumSHA256 !== expected.checksum) problems.push(`SHA-256 ${String(stored.ChecksumSHA256 ?? "(none)")}, expected ${expected.checksum}`);
  if (stored.ContentLength !== expected.size) problems.push(`size ${String(stored.ContentLength)}, expected ${expected.size}`);
  if (stored.ContentType !== expected.contentType) problems.push(`content type ${String(stored.ContentType)}, expected ${expected.contentType}`);
  if (problems.length === 0) return;
  if (result === "already-there") {
    throw new Error(`${key} already holds a different object (${problems.join("; ")}). Objects cannot be replaced; this release cannot be published to this bucket as it is.`);
  }
  throw new Error(`${key} was uploaded but does not read back as sent (${problems.join("; ")})`);
}

function getObject(aws: AwsCli, bucket: string, key: string): Buffer {
  const temp = mkdtempSync(join(tmpdir(), "definition-publish-"));
  try {
    const out = join(temp, "object");
    try {
      aws(["s3api", "get-object", "--bucket", bucket, "--key", key, "--range", `bytes=0-${MAX_RELEASE_JSON_BYTES - 1}`, "--output", "json", out]);
    } catch (error) {
      throw new Error(`Cannot read ${key} back: ${describeFailure(error)}`);
    }
    return readFileSync(out);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** A stored release.json for the same release ID may differ from ours only
 *  in sourceCommit and build (a second run built the same files), and, for
 *  a Dev name only, source (another run of the same branch: the branch is
 *  in a hashed file, so the same ID is the same branch). Anything else is a
 *  conflict. sourceRepository is the one other field no hashed file
 *  repeats, so a release published earlier under another repository's
 *  name ends here. */
export function checkExistingReleaseJson(stored: Buffer, local: ReleaseManifest): ReleaseManifest {
  const existing = parseCanonicalReleaseJson(stored.toString("utf8"));
  const dev = manifestChannel(local) === DEV_CHANNEL;
  const strip = (m: ReleaseManifest) => {
    const { sourceCommit: _c, build: _b, ...rest } = m;
    if (dev) delete rest.source;
    return JSON.stringify(rest);
  };
  if (strip(existing) !== strip(local)) {
    if (strip({ ...existing, sourceRepository: local.sourceRepository }) === strip(local)) {
      throw new Error(
        `This release ID is already published with sourceRepository ${existing.sourceRepository}, not ${local.sourceRepository}. release.json cannot be replaced: see the kit's docs/PUBLISHING.md, "A release published with the wrong repository".`,
      );
    }
    throw new Error("A different release.json is already published for this release ID. Objects cannot be replaced; report this, it should not happen.");
  }
  return existing;
}

/* ---------- publishing ---------- */

export interface PublishOptions {
  onVerified?: ReturnType<typeof publicationWriter>;
  /** A release folder, or a releases root: publishRelease needs it to hold
   *  exactly one release, publishReleases publishes every one. */
  releaseDir: string;
  bucket: string;
  /** The commit being built. In GitHub Actions the command line passes GITHUB_SHA. */
  expectedCommit?: string;
  /** The repository it is published from. In GitHub Actions the command
   *  line passes GITHUB_REPOSITORY. */
  expectedRepository?: string;
  /** The channel every release must be built for (null: plain names). The
   *  command line passes the run's branch's in GitHub Actions, else
   *  --channel's. Not checked when left out. */
  expectedChannel?: string | null;
  /** The Dev channel's branch, refs/heads/<branch>. */
  expectedRef?: string;
  aws?: AwsCli;
  log?: (line: string) => void;
}

export interface PublishResult {
  definitionKey: string;
  releaseId: string;
  prefix: string;
  uploaded: number;
  alreadyThere: number;
  /** "uploaded", or "already-published" when release.json was there before. */
  releaseJson: "uploaded" | "already-published";
  /** For a plain release, the build number in the verified stored manifest. */
  liveBuild?: number | null;
  /** Dev releases only: the branch's ref, and, when release.json was
   *  already there, the build number it records (null when it has none). */
  dev?: { ref: string; sameAsBuild?: number | null };
}

/** Publishes the one release at options.releaseDir. */
export function publishRelease(options: PublishOptions): PublishResult {
  const { bucket, aws, log } = publishSettings(options);
  // Everything is checked before the first request.
  return publishVerified(loadVerifiedRelease(options.releaseDir, options.expectedCommit, options.expectedRepository, options.expectedChannel, options.expectedRef), bucket, aws, log);
}

/** Publishes every release at options.releaseDir (findReleaseDirs). All of
 *  them are checked before the first request. They are then published one
 *  at a time, by definition key. A failure stops the run with an error
 *  that names the releases published completely, the one that did not
 *  finish (its release.json may be missing, so the portal cannot register
 *  it until a re-run completes it) and those not started. */
export function publishReleases(options: PublishOptions): PublishResult[] {
  const { bucket, aws, log } = publishSettings(options);
  const releases = loadVerifiedReleases(options.releaseDir, options.expectedCommit, options.expectedRepository, options.expectedChannel, options.expectedRef);
  const label = (r: VerifiedRelease) => `${r.manifest.definitionKey} release ${r.manifest.releaseId}`;
  log(`${releases.length} release${releases.length === 1 ? "" : "s"} to publish: ${releases.map((r) => r.manifest.definitionKey).join(", ")}`);
  const results: PublishResult[] = [];
  for (const [i, release] of releases.entries()) {
    try {
      const result = publishVerified(release, bucket, aws, log);
      options.onVerified?.(result.definitionKey, result.releaseId, result.releaseJson === "already-published");
      results.push(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const done = releases.slice(0, i).map(label);
      const notStarted = releases.slice(i + 1).map(label);
      throw new Error(
        [
          `Publishing stopped at ${label(release)}: ${message}`,
          `Did not finish: ${label(release)}. Files it uploaded stay in the bucket; until its release.json is there the portal cannot register it. Re-run (the same commit, while it is its branch's head) to finish it.`,
          `Published completely: ${done.length ? done.join("; ") : "none"}.`,
          `Not started: ${notStarted.length ? notStarted.join("; ") : "none"}.`,
        ].join("\n"),
      );
    }
  }
  return results;
}

function publishSettings(options: PublishOptions): { bucket: string; aws: AwsCli; log: (line: string) => void } {
  const { bucket } = options;
  if (!bucket || !BUCKET.test(bucket)) throw new Error("A bucket name is required (--bucket or DEFINITION_BUCKET)");
  return { bucket, aws: options.aws ?? awsCli, log: options.log ?? ((line: string) => console.log(line)) };
}

function publishVerified(release: VerifiedRelease, bucket: string, aws: AwsCli, log: (line: string) => void): PublishResult {
  const { dir, manifest, releaseJson } = release;
  const prefix = `definitions/${manifest.definitionKey}/${manifest.releaseId}/`;
  let uploaded = 0;
  let alreadyThere = 0;

  for (const file of manifest.files) {
    const local = join(dir, ...file.path.split("/"));
    const bytes = readFileSync(local);
    // The bytes read now must still be the bytes that verified. S3 checks the
    // upload against this checksum, so what is stored is what was verified.
    if (bytes.length !== file.size || createHash("sha256").update(bytes).digest("hex") !== file.sha256) {
      throw new Error(`${file.path} changed after it was verified`);
    }
    const checksum = base64Sha256(bytes);
    const key = prefix + file.path;
    const result = putOnce(aws, bucket, key, local, file.contentType, checksum);
    checkStored(key, headObject(aws, bucket, key), { checksum, size: file.size, contentType: file.contentType }, result);
    if (result === "uploaded") uploaded += 1;
    else alreadyThere += 1;
    log(`${result === "uploaded" ? "uploaded" : "already there"}  ${file.path}`);
  }

  // release.json last: the portal treats a release as complete only when
  // release.json is there.
  const key = `${prefix}release.json`;
  const checksum = base64Sha256(releaseJson);
  const local = join(dir, "release.json");
  if (!readFileSync(local).equals(releaseJson)) throw new Error("release.json changed after it was verified");
  const result = putOnce(aws, bucket, key, local, "application/json", checksum);
  const stored = headObject(aws, bucket, key);
  if (stored.ContentType !== "application/json" || typeof stored.ContentLength !== "number" || stored.ContentLength < 1 || stored.ContentLength > MAX_RELEASE_JSON_BYTES) {
    throw new Error(`${key}: the stored release.json has unexpected metadata`);
  }
  const back = getObject(aws, bucket, key);
  if (back.length !== stored.ContentLength || base64Sha256(back) !== stored.ChecksumSHA256) {
    throw new Error(`${key}: the bytes read back do not match the stored checksum`);
  }
  let releaseJsonState: PublishResult["releaseJson"];
  let earlier: ReleaseManifest | null = null;
  if (result === "uploaded") {
    if (!back.equals(releaseJson)) throw new Error(`${key} was uploaded but reads back differently`);
    releaseJsonState = "uploaded";
    log("uploaded  release.json");
  } else if (back.equals(releaseJson)) {
    releaseJsonState = "already-published";
    earlier = manifest;
    log("already there  release.json");
  } else {
    const existing = checkExistingReleaseJson(back, manifest);
    releaseJsonState = "already-published";
    earlier = existing;
    log(`already there  release.json (published earlier from ${existing.sourceCommit ?? "an unknown commit"}${existing.build ? `, run ${existing.build.runId}` : ""})`);
  }

  log(`${earlier ? "Reused" : "Published"} ${manifest.definitionKey} release ${manifest.releaseId} to s3://${bucket}/${prefix}`);
  const out: PublishResult = { definitionKey: manifest.definitionKey, releaseId: manifest.releaseId, prefix, uploaded, alreadyThere, releaseJson: releaseJsonState };
  if (manifestChannel(manifest) === DEV_CHANNEL) {
    const ref = manifest.source!.ref;
    out.dev = { ref, ...(earlier ? { sameAsBuild: earlier.build?.number ?? null } : {}) };
    if (earlier) log(sameAsLine(earlier.build?.number ?? null, ref));
    else log(`Nothing was registered or activated. ${switchLine(ref)}`);
    return out;
  }
  if (manifestChannel(manifest) === null) {
    out.liveBuild = (earlier ?? manifest).build?.number ?? null;
    log(liveLine(out));
  }
  log("Nothing was registered or activated. Register it in the staging admin portal.");
  return out;
}

function liveLine(result: PublishResult): string {
  const action = result.releaseJson === "uploaded" ? "Published" : "Reused";
  const build = result.liveBuild == null ? "" : ` (build ${result.liveBuild})`;
  return `${action} ${result.definitionKey} release ${result.releaseId}${build}. Confirm this release ID in the staging portal.`;
}

/* ---------- Dev messages ---------- */

/** The log line for a Dev release that was already published ("Already
 *  published" when the earlier release.json has no build number), with the
 *  branch written by `show` (for logs, refused characters as \u{hex}). */
export function sameAsLine(build: number | null, ref: string, show: (branch: string) => string = escapeRefused): string {
  const branch = show(devBranchOf(ref));
  return build === null
    ? `Already published: nothing new to publish. In the portal, switch to branch ${branch} and check the commit it shows.`
    : `Same as build ${build}: nothing new to publish. In the portal, switch to branch ${branch} and pick build ${build}.`;
}

/** What to do after a new Dev release, with the branch written by `show`. */
export function switchLine(ref: string, show: (branch: string) => string = escapeRefused): string {
  return `In the staging portal, open the client's Dev tool and press "Switch to branch…", or, for a client with PDF products only, open the Dev product and press "Change release", then pick ${show(devBranchOf(ref))}.`;
}

/** The run summary's Markdown for a Dev publish: what to do next when any
 *  release was new, and each release already there. */
export function devSummary(results: readonly PublishResult[]): string {
  const dev = results.filter((r) => r.dev !== undefined);
  if (dev.length === 0) return "";
  const lines = dev.map((r) => `- ${markdownText(r.definitionKey)}: ${r.dev!.sameAsBuild === undefined ? "new release" : sameAsLine(r.dev!.sameAsBuild, r.dev!.ref, markdownText)}`);
  const fresh = dev.some((r) => r.dev!.sameAsBuild === undefined);
  const next = fresh ? [switchLine(dev[0]!.dev!.ref, markdownText), ""] : [];
  return [...next, ...lines, ""].join("\n");
}

/* ---------- the command ---------- */

/** The commit the release must have been built from. In GitHub Actions it is
 *  GITHUB_SHA and must be set; elsewhere there is none to compare with. */
export function expectedCommitFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.GITHUB_ACTIONS !== "true") return undefined;
  const sha = env.GITHUB_SHA ?? "";
  if (!COMMIT.test(sha)) throw new Error("GITHUB_SHA is not a full commit");
  return sha;
}

/** `publish <dir> --bucket <name>` uploads; `publish <dir> --check` only
 *  runs every check the publisher makes before its first upload. Both take
 *  --channel <name> outside GitHub Actions (src/channels.ts). */
export async function publishCommand(target: string | undefined, args: string[], env: NodeJS.ProcessEnv = process.env, aws?: AwsCli): Promise<void> {
  if (!target) throw new Error("Usage: publish <releaseDir | releasesRoot> (--bucket <name> | --check) [--channel <name> [--branch <name>]]");
  const valueOf = (name: string): string | undefined => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const value = args[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value`);
    return value;
  };
  const check = args.includes("--check");
  const expectedCommit = expectedCommitFromEnv(env);
  const expectedRepository = expectedRepositoryFromEnv(env);
  const choice = commandChannel(valueOf("--channel"), env, valueOf("--branch"));
  console.log(channelLine(choice));
  if (check) {
    for (const { manifest, dir } of loadVerifiedReleases(target, expectedCommit, expectedRepository, choice.channel, choice.ref)) {
      console.log(`${manifest.definitionKey} release ${manifest.releaseId} can be published (source commit ${manifest.sourceCommit})${choice.publishes ? "" : " (this ref does not publish)"}.`);
      console.log(`  ${dir}`);
    }
    return;
  }
  if (!choice.publishes) throw new Error(`Not publishing: only main and preview/<channel> publish, and this is ${choice.source}`);
  const bucket = (args.includes("--bucket") ? valueOf("--bucket") : undefined) ?? env.DEFINITION_BUCKET ?? "";
  const onVerified = publicationWriter(env, "pdf", choice.ref ?? "refs/heads/main", expectedCommit, aws ?? awsCli);
  const results = publishReleases({ onVerified, releaseDir: target, bucket, expectedCommit, expectedRepository, expectedChannel: choice.channel, expectedRef: choice.ref, aws });
  const summary = choice.channel === null
    ? results.map((r) => `- ${markdownText(liveLine(r))}\n`).join("")
    : devSummary(results);
  if (summary && env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
}
