import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

// A publication is an observation. It cannot authorize a release or establish HEAD.
export function publicationWriter(env: NodeJS.ProcessEnv, kind: "screen" | "pdf", expectedRef: string | undefined, expectedCommit: string | undefined, aws: (args: string[]) => unknown) {
  const bucket = env.ILLUSTRATA_PUBLICATION_BUCKET;
  if (bucket === undefined || bucket === "") return;
  const { GITHUB_REPOSITORY: repository, GITHUB_REPOSITORY_ID: repositoryId, GITHUB_REF: ref,
    GITHUB_SHA: commit, GITHUB_RUN_ID: runId, GITHUB_WORKFLOW_REF: workflowRef } = env;
  const runNumber = Number(env.GITHUB_RUN_NUMBER);
  const attempt = Number(env.GITHUB_RUN_ATTEMPT);
  const workflow = workflowRef?.slice(repository?.length ? repository.length + 1 : 0).split("@")[0];
  if (env.GITHUB_ACTIONS !== "true" || env.GITHUB_EVENT_NAME !== "push" ||
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) ||
    !repository || !/^[\w.-]+\/[\w.-]+$/.test(repository) ||
    !ref || ref !== expectedRef || !/^refs\/heads\/(?!preview\/).+/.test(ref) ||
    !commit || commit !== expectedCommit || !/^[a-f0-9]{40}$/.test(commit) ||
    !workflow || !/^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(workflow) ||
    workflowRef !== `${repository}/${workflow}@${ref}` ||
    !repositoryId || !runId || ![repositoryId, runId].every(id => /^[1-9]\d*$/.test(id)) ||
    ![runNumber, attempt].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error("Publication tracking requires a matching GitHub branch push and valid run identity");
  }
  const lane = ref === "refs/heads/main" ? "live" : "dev";
  return (name: string, releaseId: string, reused: boolean) => {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name) || !/^[a-f0-9]{64}$/.test(releaseId)) throw new Error("Invalid publication component");
    const key = `v1/${repositoryId}/${lane}/${kind}/${name}/${runId}/${attempt}.json`;
    const record = { version: 1, repositoryId, repository, lane, ref, kind, name, commit, workflow,
      runId, runNumber, attempt, completedAt: new Date().toISOString(), releaseId, reused };
    const temp = mkdtempSync(join(tmpdir(), "publication-"));
    try {
      const file = join(temp, "record.json");
      const body = JSON.stringify(record);
      writeFileSync(file, body);
      const target = ["--bucket", bucket, "--key", key];
      let duplicate = false;
      try {
        aws(["s3api", "put-object", ...target, "--body", file, "--if-none-match", "*", "--content-type", "application/json",
          "--checksum-sha256", createHash("sha256").update(body).digest("base64")]);
      } catch (error) {
        if (!(error instanceof Error && "stderr" in error && String(error.stderr).includes("PreconditionFailed"))) throw error;
        duplicate = true;
      }
      const out = join(temp, "verified.json");
      aws(["s3api", "get-object", ...target, "--range", "bytes=0-16384", out]);
      const bytes = readFileSync(out);
      if (bytes.length > 16384) throw new Error("Oversized publication");
      const stored = JSON.parse(bytes.toString("utf8"));
      // A retry sees the manifest written by the original invocation. Preserve
      // its outcome and time, but require exactly the same identity and bytes.
      if (duplicate && reused && typeof stored.reused === "boolean" &&
          typeof stored.completedAt === "string" && new Date(stored.completedAt).toISOString() === stored.completedAt) {
        record.completedAt = stored.completedAt;
        record.reused = stored.reused;
      }
      if (!isDeepStrictEqual(stored, record)) throw new Error("Conflicting publication");
      // GitHub binds the notice to this particular job and attempt.
      console.log(`::notice::illustrata-v1 ${kind} ${name} ${releaseId} ${record.reused ? "reused" : "new"}`);
    } catch (cause) {
      throw new Error(`Release ${releaseId} uploaded but publication tracking failed for ${key}. Check the record and retry.`, { cause });
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  };
}
