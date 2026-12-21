import { expect, it, vi } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { publicationWriter } from "../src/publication.ts";

const commit = "a".repeat(40);
const ref = "refs/heads/topic";
const env = {
  GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "push", GITHUB_SHA: commit,
  GITHUB_REPOSITORY: "org/client", GITHUB_REPOSITORY_ID: "33", GITHUB_REF: ref,
  GITHUB_WORKFLOW_REF: "org/client/.github/workflows/build.yml@" + ref,
  GITHUB_RUN_ID: "99", GITHUB_RUN_NUMBER: "13", GITHUB_RUN_ATTEMPT: "2",
  ILLUSTRATA_PUBLICATION_BUCKET: "test-records",
};
const id = "b".repeat(64);
it("writes an immutable outcome, accepts an identical retry and refuses a conflict", () => {
  let body = "";
  const aws = (args: string[]) => {
    expect(args[args.indexOf("--key") + 1]).toBe("v1/33/dev/pdf/client--dev--tool/99/2.json");
    if (args[1] === "put-object") {
      expect(args[args.indexOf("--if-none-match") + 1]).toBe("*");
      if (body) throw Object.assign(new Error(), { stderr: "PreconditionFailed" });
      body = readFileSync(args[args.indexOf("--body") + 1]!, "utf8");
    } else {
      expect(args[1]).toBe("get-object");
      writeFileSync(args.at(-1)!, body);
    }
  };
  const write = publicationWriter(env, "pdf", ref, commit, aws)!;
  const notices = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    write("client--dev--tool", id, false);
    expect(notices).toHaveBeenCalledWith(`::notice::illustrata-v1 pdf client--dev--tool ${id} new`);
  } finally { notices.mockRestore(); }
  const first = body;
  expect(JSON.parse(first)).toMatchObject({ version: 1, runNumber: 13, attempt: 2, workflow: ".github/workflows/build.yml", reused: false, releaseId: id });
  write("client--dev--tool", id, true);
  expect(body).toBe(first);
  expect(() => write("client--dev--tool", "c".repeat(64), true)).toThrow("tracking failed");
});
it("stays off for older workflows and refuses a missing or inconsistent identity", () => {
  const aws = () => { throw new Error("unexpected call"); };
  expect(publicationWriter({}, "pdf", ref, commit, aws)).toBeUndefined();
  expect(publicationWriter({ ILLUSTRATA_PUBLICATION_BUCKET: "" }, "pdf", ref, commit, aws)).toBeUndefined();
  for (const invalid of [{ GITHUB_REPOSITORY_ID: "" }, { GITHUB_SHA: "c".repeat(40) }, { GITHUB_EVENT_NAME: "pull_request" }, { GITHUB_RUN_ATTEMPT: "0" }]) {
    expect(() => publicationWriter({ ...env, ...invalid }, "pdf", ref, commit, aws)).toThrow("matching GitHub");
  }
});
