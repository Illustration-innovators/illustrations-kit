/* The workflow rules check (src/check-workflows.ts): the rules every
   workflow keeps, the allowlists this repository's own credentialed jobs are
   held to, and a client repository's callers. */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { checkClientWorkflows, checkCredentialedCommand, checkCredentialedScript, checkWorkflow, clientRules, DEV_BRANCHES, normalizeRun, publishCallerDev, publishCallerPreview, uiToolkitVersion, type WorkflowRules } from "../src/check-workflows.ts";
import { PREVIEW_CHANNELS } from "../src/channels.ts";
import { KIT_VERSION } from "../src/package.ts";
import { kitRoot } from "./helpers.ts";

/** The only run scripts the publish job of publish-release.yml may have,
 *  exactly (each line's trailing spaces and the script's last line break
 *  aside). The job can ask for AWS credentials from its first step, so
 *  change this list only together with the job, and read the change. */
const PUBLISH_RUNS: readonly string[] = [
  [
    'case "$GITHUB_REF" in',
    '  refs/heads/main | refs/heads/preview/*) branch="${GITHUB_REF#refs/heads/}" ;;',
    '  *) echo "This run is for $GITHUB_REF. Only main and preview/<channel> publish." >&2; exit 1 ;;',
    "esac",
    'head="$(git rev-parse --verify "refs/remotes/origin/$branch")"',
    'if [ "$head" != "$GITHUB_SHA" ]; then',
    '  echo "This run is for $GITHUB_SHA, but $branch is now at $head. Not publishing; the run for the head of $branch publishes." >&2',
    "  exit 1",
    "fi",
  ].join("\n"),
  "npm ci --ignore-scripts",
  'npx --no-install illustrations build-release --out "$RUNNER_TEMP/releases" --skip-design-print',
  'npx --no-install illustrations publish "$RUNNER_TEMP/releases" --check',
  [
    'missing=""',
    'case "$GITHUB_REF" in',
    '  refs/heads/main) [ -n "$ROLE_ARN" ] || missing="$missing DEFINITION_PUBLISH_ROLE_ARN" ;;',
    '  *) [ -n "$PREVIEW_ROLE_ARN" ] || missing="$missing DEFINITION_PREVIEW_PUBLISH_ROLE_ARN" ;;',
    "esac",
    '[ -n "$AWS_REGION_NAME" ] || missing="$missing DEFINITION_AWS_REGION"',
    '[ -n "$BUCKET" ] || missing="$missing DEFINITION_BUCKET"',
    'if [ -n "$missing" ]; then',
    '  echo "Repository variables not set:$missing" >&2',
    "  exit 1",
    "fi",
  ].join("\n"),
  'npx --no-install illustrations publish "$RUNNER_TEMP/releases" --bucket "$DEFINITION_BUCKET"',
];

/** The only environment variables that job may set, on a step. None at job
 *  or workflow level. */
const PUBLISH_ENV: readonly string[] = ["ROLE_ARN", "PREVIEW_ROLE_ARN", "AWS_REGION_NAME", "BUCKET", "DEFINITION_BUCKET", "ILLUSTRATA_PUBLICATION_BUCKET"];

/** The only run scripts the publish job of publish-dev.yml may have,
 *  exactly. The same care as PUBLISH_RUNS. None prints the ref. */
const DEV_RUNS: readonly string[] = [
  [
    'case "$GITHUB_REF" in',
    '  refs/heads/main | refs/heads/preview/*) echo "main and preview/** do not publish Dev builds." >&2; exit 1 ;;',
    '  refs/heads/*) branch="${GITHUB_REF#refs/heads/}" ;;',
    '  *) echo "Only a branch publishes a Dev build; this run is not for a branch." >&2; exit 1 ;;',
    "esac",
    'if ! gh api "repos/$GITHUB_REPOSITORY" --jq .id > /dev/null; then',
    '  echo "GitHub did not answer for this repository, so whether the branch still exists is unknown. Not publishing." >&2',
    "  exit 1",
    "fi",
    'encoded="$(jq -rn --arg b "$branch" \'$b | @uri | gsub("%2F"; "/")\')"',
    'errors="$(mktemp)"',
    'if head="$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/$encoded" --jq .object.sha 2> "$errors")"; then',
    '  if ! [[ "$head" =~ ^[0-9a-f]{40}$ ]]; then',
    '    echo "GitHub\'s answer for the branch is not a commit. Not publishing." >&2',
    "    exit 1",
    "  fi",
    'elif grep -q "(HTTP 404)" "$errors"; then',
    '  echo "::notice title=Dev build not published::This run\'s branch no longer exists (deleted, for example on merge). Nothing was published."',
    '  echo "publish=false" >> "$GITHUB_OUTPUT"',
    "  exit 0",
    "else",
    '  echo "GitHub did not answer for the branch (not a 404), so whether it moved on is unknown. Not publishing." >&2',
    "  exit 1",
    "fi",
    'if [ "$head" != "$GITHUB_SHA" ]; then',
    '  echo "::notice title=Dev build not published::This run is for $GITHUB_SHA, but its branch is now at $head. Nothing was published."',
    '  echo "publish=false" >> "$GITHUB_OUTPUT"',
    "  exit 0",
    "fi",
    'echo "publish=true" >> "$GITHUB_OUTPUT"',
  ].join("\n"),
  "npm ci --ignore-scripts",
  'npx --no-install illustrations build-release --out "$RUNNER_TEMP/releases" --skip-design-print --channel dev',
  'npx --no-install illustrations publish "$RUNNER_TEMP/releases" --check --channel dev',
  [
    'missing=""',
    '[ -n "$DEV_ROLE_ARN" ] || missing="$missing DEFINITION_DEV_PUBLISH_ROLE_ARN"',
    '[ -n "$AWS_REGION_NAME" ] || missing="$missing DEFINITION_AWS_REGION"',
    '[ -n "$BUCKET" ] || missing="$missing DEFINITION_BUCKET"',
    'if [ -n "$missing" ]; then',
    '  echo "Repository variables not set:$missing" >&2',
    "  exit 1",
    "fi",
  ].join("\n"),
  'npx --no-install illustrations publish "$RUNNER_TEMP/releases" --bucket "$DEFINITION_BUCKET" --channel dev',
];
const DEV_ENV: readonly string[] = ["GH_TOKEN", "DEV_ROLE_ARN", "AWS_REGION_NAME", "BUCKET", "DEFINITION_BUCKET", "ILLUSTRATA_PUBLICATION_BUCKET"];

/** The same for the job that publishes the kit to npm. */
const NPM_RUNS: readonly string[] = [
  "npm install --global --ignore-scripts npm@11.6.2",
  [
    `VERSION="$(node -p "require('./package.json').version")"`,
    'if npm view "@illustrata/illustrations-kit@$VERSION" version >/dev/null 2>&1; then',
    '  echo "@illustrata/illustrations-kit@$VERSION is already on npm; nothing to publish."',
    '  echo "published=true" >> "$GITHUB_OUTPUT"',
    "else",
    '  echo "published=false" >> "$GITHUB_OUTPUT"',
    "fi",
  ].join("\n"),
  "npm ci --ignore-scripts",
  "npm run build",
  "npm publish --access public --ignore-scripts",
];

const rules: WorkflowRules = { credentialed: { runs: PUBLISH_RUNS, env: PUBLISH_ENV }, callsAt: null, reusable: false };

/** This repository's workflows and the rules each keeps. */
const OWN: Record<string, WorkflowRules> = {
  "ci.yml": { credentialed: null, callsAt: null, reusable: false },
  "client-ci.yml": { credentialed: null, callsAt: null, reusable: true },
  "npm-publish.yml": { credentialed: { runs: NPM_RUNS, env: [] }, callsAt: null, reusable: false },
  "publish-dev.yml": { credentialed: { runs: DEV_RUNS, env: DEV_ENV }, callsAt: null, reusable: true },
  "publish-release.yml": { ...rules, reusable: true },
};
const workflows = join(kitRoot, ".github", "workflows");
const readWorkflow = (name: string) => readFileSync(join(workflows, name), "utf8");

const CHECKOUT = "actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2";
const AWS = "aws-actions/configure-aws-credentials@7474bc4690e29a8392af63c5b98e7449536d5c3a # v4.3.1";

const workflow = (opts: { top?: string; job?: string; steps?: string; on?: string }) =>
  [
    "name: Test",
    "on:",
    opts.on ?? "  push:",
    "permissions:",
    opts.top ?? "  contents: read",
    "jobs:",
    "  publish:",
    "    runs-on: ubuntu-latest",
    "    permissions:",
    opts.job ?? "      contents: read\n      id-token: write",
    "    steps:",
    `      - uses: ${CHECKOUT}`,
    "        with:",
    "          persist-credentials: false",
    opts.steps ?? "      - run: npm ci --ignore-scripts",
    "",
  ].join("\n");

const messages = (source: string) => checkWorkflow("test.yml", source, rules).map((p) => p.message);

describe("the workflow rules check", () => {
  it("passes this repository's workflows, each with its own allowlist", () => {
    expect(readdirSync(workflows).sort()).toStrictEqual(Object.keys(OWN));
    for (const [name, own] of Object.entries(OWN)) expect(checkWorkflow(name, readWorkflow(name), own), name).toStrictEqual([]);
  });

  it("passes a workflow that follows the rules", () => {
    expect(messages(workflow({}))).toStrictEqual([]);
  });

  it("refuses an action pinned to a tag or branch", () => {
    expect(messages(workflow({ steps: "      - uses: actions/setup-node@v4" }))).toStrictEqual(["actions/setup-node@v4 is not pinned to a full commit SHA"]);
    expect(messages(workflow({ steps: "      - uses: actions/setup-node@main # v4.4.0" }))).toHaveLength(1);
  });

  it("refuses a pinned action without its version comment", () => {
    expect(messages(workflow({ steps: "      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020" }))[0]).toMatch(/needs a "# vX.Y.Z" comment/);
  });

  it("refuses local actions, Docker actions and an unpinned remote reference", () => {
    const steps = "      - uses: ./.github/actions/local\n      - uses: docker://alpine:3\n      - uses: some-org/repo/.github/workflows/x.yml@v1";
    expect(messages(workflow({ steps }))).toStrictEqual([
      "./.github/actions/local: local actions are not allowed; this check cannot see what they run",
      "docker://alpine:3: Docker actions are not allowed",
      "some-org/repo/.github/workflows/x.yml@v1 is not pinned to a full commit SHA",
    ]);
  });

  it("refuses id-token at workflow level", () => {
    expect(messages(workflow({ top: "  contents: read\n  id-token: write" }))[0]).toMatch(/id-token is granted at workflow level/);
  });

  it("refuses write-all", () => {
    const source = workflow({}).replace("permissions:\n  contents: read", "permissions: write-all");
    expect(messages(source)[0]).toMatch(/write-all/);
  });

  it("refuses an install that runs scripts on a job with id-token: write", () => {
    expect(messages(workflow({ steps: "      - run: npm ci" }))[0]).toMatch(/job publish can hold AWS credentials: "npm ci" runs install scripts/);
    expect(messages(workflow({ steps: "      - run: |\n          echo start\n          npm install && npm test" }))[0]).toMatch(/"npm install" runs install scripts/);
    expect(messages(workflow({ steps: "      - run: npx illustrations publish x" }))[0]).toMatch(/use npx --no-install/);
    expect(messages(workflow({ steps: "      - run: CI=1 yarn install" }))[0]).toMatch(/yarn install/);
  });

  it("refuses an install that runs scripts on a job that configures AWS credentials", () => {
    const source = workflow({ job: "      contents: read", steps: `      - uses: ${AWS}\n        with:\n          aws-region: us-east-1\n      - run: npm ci` });
    expect(messages(source)[0]).toMatch(/can hold AWS credentials/);
  });

  it("allows installs with scripts on a job without AWS access", () => {
    expect(messages(workflow({ job: "      contents: read", steps: "      - run: npm ci" }))).toStrictEqual([]);
  });

  it("refuses npx illustrations without --no-install on any job", () => {
    const run = (line: string) => messages(workflow({ job: "      contents: read", steps: `      - run: ${line}` }));
    for (const line of ["npx illustrations doctor", "npx --yes illustrations doctor"]) expect(run(line), line).toStrictEqual(["job publish could run another package called illustrations; use npx --no-install illustrations"]);
    expect(run("npx --no-install illustrations doctor")).toStrictEqual([]);
  });

  it("refuses secrets", () => {
    expect(messages(workflow({ steps: "      - run: echo hi\n        env:\n          TOKEN: ${{ secrets.TOKEN }}" }))[0]).toMatch(/reads a secret/);
    expect(messages(workflow({ steps: `      - uses: ${CHECKOUT}\n        secrets: inherit` }))[0]).toMatch(/passes secrets/);
    for (const value of ["${{ format('{0}', secrets.T) }}", "${{ format('}}{0}', secrets.T) }}", "${{ Secrets.T }}", "${{ SECRETS['T'] }}", "${{ toJSON(secrets) }}", "a ${{ github.sha }} b ${{ secrets.T }}", "${{\n            secrets.T }}"]) {
      expect(messages(workflow({ job: "      contents: read", steps: `      - run: echo hi\n        env:\n          A: |\n            ${value}` })), value).toStrictEqual(["reads a secret; these workflows take no secrets"]);
    }
    expect(messages(workflow({ job: "      contents: read", steps: "      - run: echo hi\n        if: Secrets.T != ''" }))).toStrictEqual(["reads a secret; these workflows take no secrets"]);
    // The word alone is no expression.
    expect(messages(workflow({ job: "      contents: read", steps: "      - run: echo no secrets here" }))).toStrictEqual([]);
  });

  it("refuses pull_request_target", () => {
    expect(messages(workflow({ on: "  pull_request_target:" }))[0]).toMatch(/pull_request_target/);
  });

  it("refuses a key that appears twice in one mapping", () => {
    const source = workflow({ job: "      contents: read\n      id-token: write\n      contents: read" });
    expect(messages(source)).toStrictEqual(['"contents" appears twice in one mapping']);
    // The same key in two different steps is fine.
    expect(messages(workflow({ job: "      contents: read", steps: "      - run: echo a\n        name: A\n      - run: echo b\n        name: B" }))).toStrictEqual([]);
  });
});

describe("one command on a credentialed job", () => {
  it.each([
    ["npm ci --ignore-scripts", null],
    ["npm run publish:release -- x", null],
    ["npm test", null],
    ["npx --no-install illustrations", null],
    ["npm exec --no-install tsx", null],
    ["git rev-parse HEAD", null],
    ["npm ci", "runs install scripts"],
    ["npm i left-pad", "runs install scripts"],
    ["npm rebuild", "runs install scripts"],
    ["npm exec tsx", "may install"],
    ["npx illustrations", "use npx --no-install"],
    ["npx tsx --no-install", "use npx --no-install"],
    ["npm ci --ignore-scripts=false", "gives --ignore-scripts a value"],
    ["npm ci --ignore-scripts=true", "gives --ignore-scripts a value"],
    ["npm --prefix . ci", "puts an option before npm's command"],
    ["npm --ignore-scripts ci", "puts an option before npm's command"],
    ["sudo npm install", "runs npm other than as the command itself"],
    ["env npm ci --ignore-scripts", "runs npm other than as the command itself"],
    ['bash -c "npm ci"', "runs npm other than as the command itself"],
    ["bash -c ./script.sh", "runs through bash"],
    ["eval x", "runs through eval"],
    ["npm_config_ignore_scripts=false npm ci --ignore-scripts", "sets npm_config_ignore_scripts for npm"],
    ["npm publish", "npm publish is not a command this check knows"],
    ["pnpm install", "only npm and npx are allowed"],
    ["bun install --ignore-scripts", "only npm and npx are allowed"],
    ["yarn", "only npm and npx are allowed"],
  ])("%s", (command, expected) => {
    const result = checkCredentialedCommand(command);
    if (expected === null) expect(result).toBeNull();
    else expect(result).toContain(expected);
  });

  it("refuses a line continued with a backslash, and npm inside a command substitution", () => {
    expect(checkCredentialedScript("npm \\\n  ci")).toStrictEqual([
      '"npm \\" continues on the next line with \\; write each command on one line',
      '"npm \\": npm \\ is not a command this check knows',
    ]);
    expect(checkCredentialedScript('x="$(npm ci)"').join("\n")).toMatch(/"npm ci" runs install scripts/);
    expect(checkCredentialedScript("echo `npm ci`").join("\n")).toMatch(/"npm ci" runs install scripts/);
  });
});

/* The cases the third review found passing the command-by-command reading
   on a job with id-token: write. A credentialed job may now run only the
   scripts in its allowlist, exactly. */
describe("a job that can hold AWS credentials", () => {
  const credentialed = (run: string, extra = "") =>
    `on:\n  push:\npermissions: {}\njobs:\n  p:\n    runs-on: ubuntu-latest\n    permissions:\n      id-token: write\n${extra}    steps:\n      - run: ${run}\n`;

  it.each<[string, string, string?]>([
    ["an install flag turned back off", "npm ci --ignore-scripts --no-ignore-scripts"],
    ["a command in a variable", "$CMD ci"],
    ["a backslash before the command", "\\npm ci"],
    ["a command from the matrix", "${{ matrix.cmd }}", "    strategy:\n      matrix:\n        cmd:\n          - npm ci\n"],
    ["a command the release does not run", "npm test"],
    ["an allowed command with something after it", "npm ci --ignore-scripts && echo done"],
    ["an allowed command with an extra option", "npm ci --ignore-scripts --foreground-scripts"],
  ])("refuses %s", (_what, run, extra) => {
    const found = messages(credentialed(run, extra ?? ""));
    expect(found.length, run).toBeGreaterThan(0);
    expect(found.every((m) => m.startsWith("job p can hold AWS credentials:")), found.join("\n")).toBe(true);
  });

  it("allows each script the release's publish job runs, and nothing on a job without AWS access is limited this way", () => {
    expect(messages(credentialed("npm ci --ignore-scripts"))).toStrictEqual([]);
    expect(messages(credentialed('npx --no-install illustrations publish "$RUNNER_TEMP/releases" --check'))).toStrictEqual([]);
    expect(messages(credentialed("npm test").replace("      id-token: write\n", "      contents: read\n"))).toStrictEqual([]);
  });

  it("lists exactly the credentialed jobs' run scripts, and the command reading passes each of the publish job's", () => {
    const runsOf = (name: string, job = "publish") =>
      (parse(readWorkflow(name)) as { jobs: Record<string, { steps: { run?: string }[] }> }).jobs[job]!.steps.flatMap((step) => (step.run === undefined ? [] : [normalizeRun(step.run)]));
    expect(runsOf("publish-release.yml")).toStrictEqual([...PUBLISH_RUNS]);
    expect(runsOf("publish-release.yml", "publish-preview")).toStrictEqual([...PUBLISH_RUNS]);
    expect(runsOf("npm-publish.yml")).toStrictEqual([...NPM_RUNS]);
    for (const run of PUBLISH_RUNS) expect(checkCredentialedScript(run), run).toStrictEqual([]);
  });

  it("refuses environment variables it does not list, at any level, and a working directory", () => {
    const step = (extra: string) => credentialed("npm ci --ignore-scripts").replace("      - run: npm ci --ignore-scripts\n", `      - run: npm ci --ignore-scripts\n${extra}`);
    expect(messages(step("        env:\n          NODE_OPTIONS: --require ./x.js\n"))).toStrictEqual([
      "job p can hold AWS credentials: environment variable NODE_OPTIONS is not one it may set (its allowlist)",
    ]);
    expect(messages(step("        env:\n          BUCKET: x\n"))).toStrictEqual([]);
    expect(messages(step("        working-directory: other\n"))[0]).toMatch(/may not set working-directory/);
    expect(messages(credentialed("npm ci --ignore-scripts", "    env:\n      BUCKET: x\n"))[0]).toMatch(/job p sets environment variables/);
    expect(messages(credentialed("npm ci --ignore-scripts").replace("permissions: {}\n", "permissions: {}\nenv:\n  A: x\n"))[0]).toMatch(/the workflow sets environment variables/);
  });
});

/* The cases the review found passing the earlier line-by-line check. Each
   must now give at least the problem named. */
const head = "on:\n  push:\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-latest\n";
describe("the cases that fooled the earlier check", () => {
  it.each([
    ["an unpinned action in flow style", `${head}    steps:\n      - {uses: actions/checkout@v4}\n`, /uses a flow collection/],
    ["--ignore-scripts=false", `${head}    permissions:\n      id-token: write\n    steps:\n      - run: npm ci --ignore-scripts=false\n`, /gives --ignore-scripts a value/],
    ["inline job permissions", `${head}    permissions: { id-token: write, contents: read }\n    steps:\n      - run: npm ci\n`, /uses a flow collection/],
    ["a local composite action", `${head}    steps:\n      - uses: ./.github/actions/anything\n`, /local actions are not allowed/],
    ["a reusable workflow with secrets: inherit", "on:\n  push:\npermissions: {}\njobs:\n  a:\n    uses: org/repo/.github/workflows/x.yml@0123456789012345678901234567890123456789 # v1.0.0\n    secrets: inherit\n", /passes secrets/],
    ["an anchor and alias", `${head}    env: &e\n      A: "1"\n    steps:\n      - run: echo hi\n        env: *e\n`, /alias/],
    ["defaults that change the shell", `${head}    defaults:\n      run:\n        shell: python {0}\n    steps:\n      - run: print(1)\n`, /defaults is not allowed/],
    ["a step shell other than bash", `${head}    steps:\n      - run: print(1)\n        shell: python {0}\n`, /shell must be bash/],
    ["a container", `${head}    container: node:22\n    steps:\n      - run: echo hi\n`, /uses container \(Docker images\)/],
    ["npm settings in env", `${head}    permissions:\n      id-token: write\n    env:\n      NPM_CONFIG_IGNORE_SCRIPTS: "false"\n    steps:\n      - run: npm ci --ignore-scripts\n`, /NPM_CONFIG_IGNORE_SCRIPTS changes how npm behaves/],
    ["a second document", `${head}    steps:\n      - run: echo hi\n---\nname: other\n`, /exactly one YAML document/],
    ["permissions written as one word", `${head}    permissions: read-all\n    steps:\n      - run: echo hi\n`, /permissions must be a mapping/],
    ["an unknown trigger", "on:\n  workflow_run:\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n", /trigger "workflow_run" is not one this check knows/],
  ])("%s", (_what, source, expected) => {
    expect(messages(source).join("\n")).toMatch(expected);
  });

  it("refuses each of npm --prefix, a continued npm, sudo npm and bash -c npm on a credentialed job", () => {
    const source = `${head}    permissions:\n      id-token: write\n    steps:\n      - run: npm --prefix . ci\n      - run: |\n          npm \\\n            ci\n      - run: sudo npm install\n      - run: bash -c "npm ci"\n`;
    const problems = checkWorkflow("test.yml", source, rules);
    expect(new Set(problems.map((p) => p.line))).toStrictEqual(new Set([10, 11, 14, 15]));
  });
});

/** The run script of a step that runs a command input, read from env. */
const commandScript = (env: string, fallback: string) =>
  `command="$${env}"\nif [ -z "\${command//[[:space:]]/}" ]; then command="${fallback}"; fi\necho "> $command"\nbash -eo pipefail -c "$command"\n`;

describe("the command inputs", () => {
  type Step = { name?: string; run?: string; env?: Record<string, string> };
  for (const file of ["client-ci.yml", "publish-release.yml", "publish-dev.yml"]) {
    it(`${file} takes typecheck-command and test-command, with today's commands as defaults, and runs them from env`, () => {
      const wf = parse(readWorkflow(file)) as { on: { workflow_call: { inputs: Record<string, { type: string; default?: string; required?: boolean }> } }; jobs: Record<string, { steps: Step[] }> };
      const inputs = wf.on.workflow_call.inputs;
      expect([inputs["typecheck-command"], inputs["test-command"]].map((i) => [i?.type, i?.default, i?.required])).toStrictEqual([["string", "npm run typecheck", undefined], ["string", "npm test", undefined]]);
      const job = file === "client-ci.yml" ? wf.jobs.verify! : wf.jobs.test!;
      expect(job.steps.find((s) => s.env?.TYPECHECK_COMMAND)).toStrictEqual({ name: "Type check (typecheck-command)", env: { TYPECHECK_COMMAND: "${{ inputs.typecheck-command }}" }, run: commandScript("TYPECHECK_COMMAND", "npm run typecheck") });
      expect(job.steps.find((s) => s.env?.TEST_COMMAND)).toStrictEqual({ name: "Tests (test-command)", env: { TEST_COMMAND: "${{ inputs.test-command }}" }, run: commandScript("TEST_COMMAND", "npm test") });
      // No expression in any script: the commands arrive only through env.
      for (const s of job.steps) expect(s.run ?? "").not.toContain("${{");
    });
  }

  it("never reach the publish jobs, which can hold AWS credentials", () => {
    const wf = parse(readWorkflow("publish-release.yml")) as { jobs: { publish: unknown; "publish-preview": unknown } };
    expect(JSON.stringify(wf.jobs.publish)).not.toMatch(/typecheck-command|test-command|TYPECHECK_COMMAND|TEST_COMMAND/);
    expect(JSON.stringify(wf.jobs["publish-preview"])).not.toMatch(/typecheck-command|test-command|TYPECHECK_COMMAND|TEST_COMMAND/);
  });

  it("run the default for an empty or blank input, and the given command otherwise", () => {
    const run = (value: string) => execFileSync("bash", ["-c", commandScript("TEST_COMMAND", "echo default")], { env: { ...process.env, TEST_COMMAND: value }, encoding: "utf8" });
    expect(run("")).toBe("> echo default\ndefault\n");
    expect(run("  \t ")).toBe("> echo default\ndefault\n");
    expect(run("echo given")).toBe("> echo given\ngiven\n");
  });
});

describe("the reusable publish workflow", () => {
  type Step = { name?: string; uses?: string; run?: string; with?: Record<string, unknown> };
  type Job = { if?: string; needs?: string; permissions?: Record<string, string>; environment?: string; steps: (Step & { if?: string; env?: Record<string, string> })[] };
  const text = readWorkflow("publish-release.yml");
  const release = parse(text) as { on: { workflow_call: { inputs: Record<string, { required?: boolean }> } }; permissions: object; concurrency: object; jobs: Record<string, Job> };
  const { test, publish, "publish-preview": preview } = release.jobs as { test: Job; publish: Job; "publish-preview": Job };
  const indexOf = (steps: Step[], match: (s: Step) => boolean) => steps.findIndex(match);

  it("takes exactly the role, region and bucket, and the optional preview role, grants nothing at workflow level, and runs one publish at a time without cancelling one", () => {
    expect(Object.keys(release.on)).toStrictEqual(["workflow_call"]);
    expect(Object.entries(release.on.workflow_call.inputs).map(([name, i]) => [name, i.required])).toStrictEqual([
      ["role-arn", true], ["aws-region", true], ["bucket", true], ["preview-role-arn", undefined], ["typecheck-command", undefined], ["test-command", undefined],
    ]);
    // Old callers pass no preview role: its default is empty, never another role.
    expect((release.on.workflow_call.inputs["preview-role-arn"] as { default?: unknown }).default).toBe("");
    expect(release.permissions).toStrictEqual({});
    expect(release.concurrency).toStrictEqual({ group: "illustrations-kit-publish-${{ github.ref }}", "cancel-in-progress": false });
  });

  it("runs the test job on main or a preview branch, publish only on main and publish-preview only on a preview branch with the preview role", () => {
    expect(test.if).toBe("vars.DEFINITION_PUBLISH_ENABLED == 'true' && (github.ref == 'refs/heads/main' || startsWith(github.ref, 'refs/heads/preview/'))");
    expect(publish.if).toBe("vars.DEFINITION_PUBLISH_ENABLED == 'true' && github.ref == 'refs/heads/main'");
    expect(preview.if).toBe("vars.DEFINITION_PUBLISH_ENABLED == 'true' && startsWith(github.ref, 'refs/heads/preview/') && inputs.preview-role-arn != ''");
  });

  it("fixes each publish job's environment and role in the file, and limits publication tracking to push releases", () => {
    const role = (job: Job) => job.steps.find((x) => x.uses?.startsWith("aws-actions/configure-aws-credentials@"))?.with;
    expect([publish.environment, role(publish)]).toStrictEqual(["staging-candidates", { "role-to-assume": "${{ inputs.role-arn }}", "aws-region": "${{ inputs.aws-region }}" }]);
    expect([preview.environment, role(preview)]).toStrictEqual(["staging-preview-pdfs", { "role-to-assume": "${{ inputs.preview-role-arn }}", "aws-region": "${{ inputs.aws-region }}" }]);
    const rest = (job: Job) => JSON.stringify({ ...job, name: null, if: null, environment: null, steps: job.steps.map((x) => (x.uses?.startsWith("aws-actions/") ? { ...x, with: null } : x)) });
    expect(publish.steps.at(-1)?.env?.ILLUSTRATA_PUBLICATION_BUCKET).toBe("${{ github.event_name == 'push' && vars.ILLUSTRATA_PUBLICATION_BUCKET || '' }}");
    expect(rest(preview)).not.toContain("ILLUSTRATA_PUBLICATION_BUCKET");
    expect(rest(preview)).toBe(JSON.stringify(JSON.parse(rest(publish)), (key, value) => key === "ILLUSTRATA_PUBLICATION_BUCKET" ? undefined : value));
    // Nothing in either reads a channel or branch from the caller.
    for (const job of [publish, preview]) expect(JSON.stringify(job)).not.toMatch(/inputs\.(channel|branch|ref)\b/);
    const check = publish.steps.find((x) => /Repository variables not set/.test(x.run ?? ""));
    expect(check?.env).toStrictEqual({ ROLE_ARN: "${{ inputs.role-arn }}", PREVIEW_ROLE_ARN: "${{ inputs.preview-role-arn }}", AWS_REGION_NAME: "${{ inputs.aws-region }}", BUCKET: "${{ inputs.bucket }}" });
  });

  /** Runs a script of the publish job in a made-up repository with main,
   *  preview/next and a feature branch. */
  const runScript = (script: string, env: Record<string, string>, setUp: (git: (...args: string[]) => string) => Record<string, string> = () => ({})) => {
    const dir = mkdtempSync(join(tmpdir(), "illustrations-publish-ref-"));
    try {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Pat Builder", "-c", "user.email=pat@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();
      git("init", "--quiet");
      git("commit", "--quiet", "--allow-empty", "-m", "first");
      const main = git("rev-parse", "HEAD");
      git("commit", "--quiet", "--allow-empty", "-m", "next work");
      const next = git("rev-parse", "HEAD");
      git("update-ref", "refs/remotes/origin/main", main);
      git("update-ref", "refs/remotes/origin/preview/next", next);
      git("update-ref", "refs/remotes/origin/feature/x", next);
      const extra = setUp(git);
      const vars: Record<string, string> = { main, next, ...extra };
      const resolved = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v.replace(/^@(\w+)$/, (_m, name: string) => vars[name] ?? "")]));
      return spawnSync("bash", ["-eo", "pipefail", "-c", script], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...resolved } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("publishes only from the head of main or of a preview branch", () => {
    const head = PUBLISH_RUNS[0]!;
    expect(runScript(head, { GITHUB_REF: "refs/heads/main", GITHUB_SHA: "@main" }).status).toBe(0);
    expect(runScript(head, { GITHUB_REF: "refs/heads/preview/next", GITHUB_SHA: "@next" }).status).toBe(0);
    // main's head is not the preview branch's head, and the reverse.
    expect(runScript(head, { GITHUB_REF: "refs/heads/preview/next", GITHUB_SHA: "@main" })).toMatchObject({ status: 1, stderr: expect.stringMatching(/^This run is for [a-f0-9]{40}, but preview\/next is now at [a-f0-9]{40}\. Not publishing; the run for the head of preview\/next publishes\.$/m) });
    expect(runScript(head, { GITHUB_REF: "refs/heads/main", GITHUB_SHA: "@next" })).toMatchObject({ status: 1, stderr: expect.stringMatching(/but main is now at/) });
    // Any other ref, even one whose commit is a branch's head.
    for (const ref of ["refs/heads/feature/x", "refs/tags/v1.0.0", "refs/pull/3/merge", "refs/heads/preview", "refs/heads/previewnext", "refs/heads/mainline", ""]) {
      expect(runScript(head, { GITHUB_REF: ref, GITHUB_SHA: "@next" }), ref).toMatchObject({ status: 1, stderr: expect.stringMatching(/Only main and preview\/<channel> publish\./) });
    }
    // A preview branch that is not on the remote.
    expect(runScript(head, { GITHUB_REF: "refs/heads/preview/gone", GITHUB_SHA: "@next" }).status).not.toBe(0);
  });

  it("requires the role of the run's branch", () => {
    const check = PUBLISH_RUNS[4]!;
    const set = { AWS_REGION_NAME: "r", BUCKET: "b" };
    expect(runScript(check, { ...set, GITHUB_REF: "refs/heads/main", ROLE_ARN: "a" }).status).toBe(0);
    expect(runScript(check, { ...set, GITHUB_REF: "refs/heads/main", PREVIEW_ROLE_ARN: "p" }).stderr).toBe("Repository variables not set: DEFINITION_PUBLISH_ROLE_ARN\n");
    expect(runScript(check, { ...set, GITHUB_REF: "refs/heads/preview/next", PREVIEW_ROLE_ARN: "p" }).status).toBe(0);
    expect(runScript(check, { ...set, GITHUB_REF: "refs/heads/preview/next", ROLE_ARN: "a" }).stderr).toBe("Repository variables not set: DEFINITION_PREVIEW_PUBLISH_ROLE_ARN\n");
    expect(runScript(check, { GITHUB_REF: "refs/heads/preview/next" }).stderr).toBe("Repository variables not set: DEFINITION_PREVIEW_PUBLISH_ROLE_ARN DEFINITION_AWS_REGION DEFINITION_BUCKET\n");
  });

  it("checks the release target first in the test job: the ref, a known channel and the preview role", () => {
    const first = test.steps[0]!;
    expect(first).toMatchObject({ name: "Release target", env: { ROLE_ARN: "${{ inputs.role-arn }}", PREVIEW_ROLE_ARN: "${{ inputs.preview-role-arn }}" } });
    expect(first.if).toBeUndefined();
    // The workflow's list of channels is the kit's.
    expect(/^KNOWN_CHANNELS="([a-z0-9 ]*)"$/m.exec(first.run!)?.[1]?.split(" ")).toStrictEqual([...PREVIEW_CHANNELS]);
    // An exact match, not a grep through a pipe.
    expect(first.run).toMatch(/\[\[ "\$channel" =~ \^\[a-z\]\[a-z0-9\]\{0,15\}\$ \]\]/);
    expect(first.run).not.toMatch(/grep/);
    const target = (env: Record<string, string>) => runScript(first.run!, env);
    const main = "arn:aws:iam::000000000000:role/main-publisher";
    const pre = "arn:aws:iam::000000000000:role/pdf-publisher-x-preview";
    expect(target({ GITHUB_REF: "refs/heads/main", ROLE_ARN: main })).toMatchObject({ status: 0, stdout: "Publishing plain names from main (job publish, environment staging-candidates).\n" });
    // main's role is not judged by its name: a publisher named ...-preview passes on main.
    expect(target({ GITHUB_REF: "refs/heads/main", ROLE_ARN: pre }).status).toBe(0);
    expect(target({ GITHUB_REF: "refs/heads/preview/next", ROLE_ARN: main, PREVIEW_ROLE_ARN: pre })).toMatchObject({ status: 0, stdout: "Publishing channel next names from refs/heads/preview/next (job publish-preview, environment staging-preview-pdfs).\n" });
    expect(target({ GITHUB_REF: "refs/heads/preview/next", PREVIEW_ROLE_ARN: "" })).toMatchObject({ status: 1, stderr: expect.stringMatching(/DEFINITION_PREVIEW_PUBLISH_ROLE_ARN.*staging-preview-pdfs/) });
    // The same role twice, and a preview role whose name says otherwise.
    expect(target({ GITHUB_REF: "refs/heads/preview/next", ROLE_ARN: pre, PREVIEW_ROLE_ARN: pre })).toMatchObject({ status: 1, stderr: expect.stringMatching(/preview-role-arn is the same role as role-arn/) });
    expect(target({ GITHUB_REF: "refs/heads/preview/next", ROLE_ARN: pre, PREVIEW_ROLE_ARN: main })).toMatchObject({ status: 1, stderr: expect.stringMatching(/ends in -preview/) });
    for (const ref of ["refs/heads/preview/beta", "refs/heads/preview/main", "refs/heads/preview/Next", "refs/heads/preview/next/x", "refs/heads/preview/a/next", "refs/heads/preview/", "refs/heads/preview/next;x", "refs/heads/preview/next x", "refs/heads/preview/*"]) {
      expect(target({ GITHUB_REF: ref, ROLE_ARN: main, PREVIEW_ROLE_ARN: pre }), ref).toMatchObject({ status: 1, stderr: expect.stringMatching(/is not the branch of a known release channel \(known: next\)/) });
    }
    for (const ref of ["refs/heads/feature/x", "refs/tags/v1.0.0", "refs/pull/3/merge", ""]) {
      expect(target({ GITHUB_REF: ref, ROLE_ARN: main, PREVIEW_ROLE_ARN: pre }), ref).toMatchObject({ status: 1, stderr: expect.stringMatching(/Releases publish only from main or preview\/<channel>/) });
    }
  });

  it("runs the tests in a job with no AWS access, and passes nothing to the publish job", () => {
    expect(Object.keys(release.jobs)).toStrictEqual(["test", "publish", "publish-preview"]);
    expect(test.permissions).toStrictEqual({ contents: "read" });
    expect(test.steps.map((s) => s.run).filter(Boolean)).toStrictEqual([
      test.steps[0]!.run,
      "npm ci --ignore-scripts",
      "bash node_modules/@illustrata/illustrations-kit/scripts/install-typst.sh",
      "npx --no-install illustrations doctor",
      commandScript("TYPECHECK_COMMAND", "npm run typecheck"),
      commandScript("TEST_COMMAND", "npm test"),
      'npx --no-install illustrations build-release --out "$RUNNER_TEMP/releases"',
    ]);
    expect(publish.needs).toBe("test");
    expect(preview.needs).toBe("test");
    expect(text).not.toMatch(/upload-artifact|download-artifact|outputs:/);
    // No package cache where credentials may be held: another job writes it.
    expect(publish.steps.find((s) => s.uses?.startsWith("actions/setup-node@"))?.with).toStrictEqual({ "node-version-file": ".nvmrc" });
  });

  it.each(["publish", "publish-preview"])("has the %s job check out, stop unless at its branch's head, install without scripts, build and check its own release, and only then take credentials", (name) => {
    const job = release.jobs[name]!;
    const s = job.steps;
    expect(job.permissions).toStrictEqual({ contents: "read", "id-token": "write" });
    const checkout = indexOf(s, (x) => x.run === undefined && (x.uses?.startsWith("actions/checkout@") ?? false));
    const headCheck = indexOf(s, (x) => normalizeRun(x.run ?? "") === PUBLISH_RUNS[0]);
    const install = indexOf(s, (x) => x.run === "npm ci --ignore-scripts");
    const build = indexOf(s, (x) => x.run === PUBLISH_RUNS[2]);
    const check = indexOf(s, (x) => x.run === PUBLISH_RUNS[3]);
    const inputs = indexOf(s, (x) => /Repository variables not set/.test(x.run ?? ""));
    const credentials = indexOf(s, (x) => x.uses?.startsWith("aws-actions/configure-aws-credentials@") ?? false);
    const upload = indexOf(s, (x) => x.run === PUBLISH_RUNS[5]);
    expect(s[checkout]?.with).toMatchObject({ "persist-credentials": false, "fetch-depth": 0 });
    const order = [checkout, headCheck, install, build, check, inputs, credentials, upload];
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toStrictEqual(order);
    expect(credentials).toBe(s.length - 2);
    expect(upload).toBe(s.length - 1);
  });
});

describe("the Dev publish workflow", () => {
  type Step = { name?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string> };
  type Job = { name?: string; if?: string; needs?: string; permissions?: Record<string, string>; environment?: string; concurrency?: unknown; steps: Step[] };
  it("tracks Dev push publishes only", () => {
    expect(publish.steps.at(-1)?.env?.ILLUSTRATA_PUBLICATION_BUCKET).toBe("${{ github.event_name == 'push' && vars.ILLUSTRATA_PUBLICATION_BUCKET || '' }}");
  });
  const text = readWorkflow("publish-dev.yml");
  const wf = parse(text) as { on: { workflow_call: { inputs: Record<string, { required?: boolean; default?: unknown }> } }; permissions: object; concurrency?: object; jobs: Record<string, Job> };
  const { "not-set-up": notSetUp, test, publish } = wf.jobs as { "not-set-up": Job; test: Job; publish: Job };
  const indexOf = (steps: Step[], match: (s: Step) => boolean) => steps.findIndex(match);
  const WHERE = "(github.event_name == 'push' || github.event_name == 'workflow_dispatch') && !github.event.repository.fork && startsWith(github.ref, 'refs/heads/') && github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/heads/preview/')";

  /** Runs a script in a made-up repository whose remote has main, a
   *  feature branch and a branch with a name that must not be printed. */
  const runScript = (script: string, env: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "illustrations-dev-ref-"));
    try {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Sample Builder", "-c", "user.email=builder@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();
      git("init", "--quiet");
      git("commit", "--quiet", "--allow-empty", "-m", "first");
      const main = git("rev-parse", "HEAD");
      git("commit", "--quiet", "--allow-empty", "-m", "branch work");
      const work = git("rev-parse", "HEAD");
      git("update-ref", "refs/remotes/origin/main", main);
      git("update-ref", "refs/remotes/origin/fix-rounding", work);
      git("update-ref", "refs/remotes/origin/feature/Äpfel", work);
      git("update-ref", "refs/remotes/origin/preview/next", work);
      const vars: Record<string, string> = { main, work };
      const resolved = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v.replace(/^@(\w+)$/, (_m, name: string) => vars[name] ?? "")]));
      return spawnSync("bash", ["-eo", "pipefail", "-c", script], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH ?? "", ...resolved } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("takes the Dev role (optional), the region and the bucket, grants nothing at workflow level and has no workflow-wide queue", () => {
    expect(Object.keys(wf.on)).toStrictEqual(["workflow_call"]);
    expect(Object.entries(wf.on.workflow_call.inputs).map(([name, i]) => [name, i.required])).toStrictEqual([
      ["dev-role-arn", undefined], ["aws-region", true], ["bucket", true], ["typecheck-command", undefined], ["test-command", undefined],
    ]);
    expect(wf.on.workflow_call.inputs["dev-role-arn"]!.default).toBe("");
    expect(wf.permissions).toStrictEqual({});
    expect(wf.concurrency).toBeUndefined();
    expect(Object.keys(wf.jobs)).toStrictEqual(["not-set-up", "test", "publish"]);
  });

  it("runs only for a push or a manual run on a branch of the repository itself that is not main or preview/**, and skips with a notice without the Dev role", () => {
    expect(test.if).toBe(`vars.DEFINITION_PUBLISH_ENABLED == 'true' && inputs.dev-role-arn != '' && ${WHERE}`);
    expect(publish.if).toBe(test.if);
    expect(notSetUp.if).toBe("vars.DEFINITION_PUBLISH_ENABLED == 'true' && inputs.dev-role-arn == ''");
    expect(notSetUp.permissions).toStrictEqual({ contents: "read" });
    expect(notSetUp.steps).toHaveLength(1);
    expect(notSetUp.steps[0]!.run).toMatch(/^echo "::notice title=Dev build not published::This workflow passes no dev-role-arn, or the repository variable DEFINITION_DEV_PUBLISH_ROLE_ARN it passes is empty, so no Dev build was checked or published\./);
    expect(notSetUp.steps[0]!.run).not.toMatch(/exit/);
  });

  it("lets a newer run cancel the checks and build of one started the same way, never a publish that has started", () => {
    expect(test.concurrency).toStrictEqual({ group: "illustrations-kit-dev-test-${{ github.event_name }}-${{ github.ref }}", "cancel-in-progress": true });
    expect(publish.concurrency).toStrictEqual({ group: "illustrations-kit-dev-publish-${{ github.ref }}", "cancel-in-progress": false });
    expect(publish.needs).toBe("test");
  });

  it("never lets a manual run cancel a push's checks, and queues both in one publish group", () => {
    const group = (job: Job, event: string, ref = "refs/heads/fix-rounding") => {
      const name = (job.concurrency as { group: string }).group.replaceAll("${{ github.event_name }}", event).replaceAll("${{ github.ref }}", ref);
      expect(name).not.toContain("${{");
      return name;
    };
    expect(group(test, "workflow_dispatch")).not.toBe(group(test, "push"));
    for (const event of ["push", "workflow_dispatch"]) expect(group(test, event, "refs/heads/other")).not.toBe(group(test, event));
    expect(group(publish, "workflow_dispatch")).toBe(group(publish, "push"));
    expect(group(publish, "push", "refs/heads/other")).not.toBe(group(publish, "push"));
  });

  it("fixes its environment and role in the file and reads no branch from the caller", () => {
    expect(publish.environment).toBe("staging-dev");
    expect(publish.permissions).toStrictEqual({ contents: "read", "id-token": "write" });
    expect(test.permissions).toStrictEqual({ contents: "read" });
    expect(publish.steps.find((x) => x.uses?.startsWith("aws-actions/configure-aws-credentials@"))?.with).toStrictEqual({ "role-to-assume": "${{ inputs.dev-role-arn }}", "aws-region": "${{ inputs.aws-region }}" });
    expect(text).not.toMatch(/inputs\.(channel|branch|ref)\b/);
    expect(JSON.stringify(publish)).not.toMatch(/typecheck-command|test-command|TYPECHECK_COMMAND|TEST_COMMAND/);
    expect(text).not.toMatch(/upload-artifact|download-artifact|outputs:/);
    expect(publish.steps.find((s) => s.uses?.startsWith("actions/setup-node@"))?.with).toStrictEqual({ "node-version-file": ".nvmrc" });
  });

  it("asks for its branch's head first, then checks out, installs without scripts, builds and checks its own releases, and only then takes credentials", () => {
    const s = publish.steps;
    const checkout = indexOf(s, (x) => x.uses?.startsWith("actions/checkout@") ?? false);
    const order = [...DEV_RUNS.slice(0, 1).map((run) => indexOf(s, (x) => normalizeRun(x.run ?? "") === run)), checkout, ...DEV_RUNS.slice(1, 5).map((run) => indexOf(s, (x) => normalizeRun(x.run ?? "") === run)), indexOf(s, (x) => x.uses?.startsWith("aws-actions/configure-aws-credentials@") ?? false), indexOf(s, (x) => x.run === DEV_RUNS[5])];
    expect(order[0]).toBe(0);
    // Only the commit: the build reads HEAD, the tree and the commit's message.
    expect(s[checkout]?.with).toStrictEqual({ "persist-credentials": false });
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toStrictEqual(order);
    expect(order.at(-1)).toBe(s.length - 1);
    expect(s.find((x) => /Repository variables not set/.test(x.run ?? ""))?.env).toStrictEqual({ DEV_ROLE_ARN: "${{ inputs.dev-role-arn }}", AWS_REGION_NAME: "${{ inputs.aws-region }}", BUCKET: "${{ inputs.bucket }}" });
  });

  it("runs the tests with no AWS access, building Dev releases for the run's branch", () => {
    expect(test.steps.map((x) => x.run).filter(Boolean)).toStrictEqual([
      test.steps[0]!.run,
      "npm ci --ignore-scripts",
      "bash node_modules/@illustrata/illustrations-kit/scripts/install-typst.sh",
      "npx --no-install illustrations doctor --channel dev",
      commandScript("TYPECHECK_COMMAND", "npm run typecheck"),
      commandScript("TEST_COMMAND", "npm test"),
      'npx --no-install illustrations build-release --out "$RUNNER_TEMP/releases" --channel dev',
    ]);
    expect(test.steps[0]).toMatchObject({ name: "Release target", env: { DEV_ROLE_ARN: "${{ inputs.dev-role-arn }}" } });
  });

  it("checks the release target before any repository code: a branch, not main or preview/**, and a Dev role", () => {
    const target = (env: Record<string, string>) => runScript(test.steps[0]!.run!, env);
    const role = "arn:aws:iam::000000000000:role/illustrata-dev-pdf-publisher-sample-dev";
    for (const ref of ["refs/heads/fix-rounding", "refs/heads/feature/Äpfel", "refs/heads/mainline", "refs/heads/previews", "refs/heads/a\u202Eb"]) {
      expect(target({ GITHUB_REF: ref, DEV_ROLE_ARN: role }), ref).toMatchObject({ status: 0, stdout: "Publishing Dev names, <clientKey>--dev--<productKey>, from this branch (job publish, environment staging-dev).\n" });
    }
    for (const ref of ["refs/heads/main", "refs/heads/preview/next", "refs/heads/preview/x"]) {
      expect(target({ GITHUB_REF: ref, DEV_ROLE_ARN: role }), ref).toMatchObject({ status: 1, stderr: "main and preview/** do not publish Dev builds; publish-release.yml publishes them.\n" });
    }
    for (const ref of ["refs/tags/v1", "refs/pull/1/merge", ""]) {
      expect(target({ GITHUB_REF: ref, DEV_ROLE_ARN: role }), ref).toMatchObject({ status: 1, stderr: "Only a branch publishes a Dev build; this run is not for a branch.\n" });
    }
    for (const other of ["arn:aws:iam::000000000000:role/illustrata-pdf-publisher-sample", "arn:aws:iam::000000000000:role/x-preview", ""]) {
      expect(target({ GITHUB_REF: "refs/heads/fix-rounding", DEV_ROLE_ARN: other }), other).toMatchObject({ status: 1, stderr: expect.stringMatching(/ends in -dev/) });
    }
  });

  /** The head check with a stand-in gh: `repo` answers the repository
   *  call (ok, or an HTTP status), `ref` the branch call (a commit, an
   *  HTTP status, or "empty"/"malformed"). Returns the exit status, what it
   *  printed, the publish output and the paths gh was asked for. */
  const head = (env: Record<string, string>, repo = "ok", ref = "@sha") => {
    const dir = mkdtempSync(join(tmpdir(), "illustrations-dev-gh-"));
    try {
      const out = join(dir, "output");
      const calls = join(dir, "calls");
      writeFileSync(out, "");
      writeFileSync(calls, "");
      const bin = join(dir, "bin");
      mkdirSync(bin);
      writeFileSync(
        join(bin, "gh"),
        [
          "#!/bin/bash",
          'printf "%s\\n" "$2" >> "$FAKE_CALLS"',
          '[ "$GH_TOKEN" = "a-token" ] || { echo "gh: no token" >&2; exit 4; }',
          'answer() { case "$1" in',
          '  ok) echo 12345 ;;',
          '  empty) ;;',
          '  malformed) echo "not a commit" ;;',
          '  [0-9][0-9][0-9]) echo "{\\"message\\":\\"x\\"}"; echo "gh: Failed (HTTP $1)" >&2; exit 1 ;;',
          '  *) echo "$1" ;;',
          "esac; }",
          'case "$2" in',
          '  */git/ref/heads/*) answer "$FAKE_REF" ;;',
          '  *) answer "$FAKE_REPO" ;;',
          "esac",
        ].join("\n") + "\n",
        { mode: 0o755 },
      );
      const sha = "a".repeat(40);
      const resolved = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v === "@sha" ? sha : v === "@other" ? "b".repeat(40) : v]));
      const r = spawnSync("bash", ["-eo", "pipefail", "-c", DEV_RUNS[0]!], {
        cwd: dir,
        encoding: "utf8",
        env: { PATH: `${bin}:${process.env.PATH ?? ""}`, GH_TOKEN: "a-token", GITHUB_REPOSITORY: "sample-org/sample-illustrations", GITHUB_SHA: sha, GITHUB_OUTPUT: out, FAKE_CALLS: calls, FAKE_REPO: repo, FAKE_REF: ref === "@sha" ? sha : ref === "@other" ? "b".repeat(40) : ref, ...resolved },
      });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr, output: readFileSync(out, "utf8"), calls: readFileSync(calls, "utf8").split("\n").filter(Boolean) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const fix = { GITHUB_REF: "refs/heads/fix-rounding" };

  it("publishes when GitHub says the branch is at the run's commit, asking for the repository first and the branch by its encoded name", () => {
    expect(head(fix)).toStrictEqual({ status: 0, stdout: "", stderr: "", output: "publish=true\n", calls: ["repos/sample-org/sample-illustrations", "repos/sample-org/sample-illustrations/git/ref/heads/fix-rounding"] });
    for (const [branch, encoded] of [
      ["feature/Äpfel", "feature/%C3%84pfel"],
      ["fix#2", "fix%232"],
      ["100%-done", "100%25-done"],
      ["team/a/b", "team/a/b"],
    ]) {
      const r = head({ GITHUB_REF: `refs/heads/${branch}` });
      expect(r, branch).toMatchObject({ status: 0, output: "publish=true\n" });
      expect(r.calls[1], branch).toBe(`repos/sample-org/sample-illustrations/git/ref/heads/${encoded}`);
    }
  });

  it("ends green with a notice, publishing nothing, when the branch moved on or is gone, and prints no branch", () => {
    const moved = head(fix, "ok", "@other");
    expect(moved).toMatchObject({ status: 0, output: "publish=false\n", stdout: `::notice title=Dev build not published::This run is for ${"a".repeat(40)}, but its branch is now at ${"b".repeat(40)}. Nothing was published.\n` });
    const gone = head(fix, "ok", "404");
    expect(gone).toMatchObject({ status: 0, output: "publish=false\n", stdout: "::notice title=Dev build not published::This run's branch no longer exists (deleted, for example on merge). Nothing was published.\n" });
    for (const r of [moved, gone]) expect(r.stdout + r.stderr).not.toContain("fix-rounding");
    const bidi = head({ GITHUB_REF: "refs/heads/a\u202Eb" }, "ok", "404");
    expect(bidi).toMatchObject({ status: 0, output: "publish=false\n" });
    expect(bidi.stdout + bidi.stderr).not.toContain("\u202E");
  });

  it("fails on any other answer, and on a repository it cannot see even when the branch call would say 404", () => {
    for (const repo of ["404", "403", "500"]) {
      expect(head(fix, repo, "404"), repo).toMatchObject({ status: 1, output: "", stderr: expect.stringContaining("GitHub did not answer for this repository") });
    }
    for (const ref of ["403", "500", "502"]) {
      expect(head(fix, "ok", ref), ref).toMatchObject({ status: 1, output: "", stderr: expect.stringContaining("GitHub did not answer for the branch (not a 404)") });
    }
    for (const ref of ["empty", "malformed"]) {
      expect(head(fix, "ok", ref), ref).toMatchObject({ status: 1, output: "", stderr: "GitHub's answer for the branch is not a commit. Not publishing.\n" });
    }
    // No token: gh fails.
    expect(head({ ...fix, GH_TOKEN: "" })).toMatchObject({ status: 1, output: "" });
  });

  it("refuses main, preview and anything that is not a branch before asking GitHub", () => {
    expect(head({ GITHUB_REF: "refs/heads/main" })).toMatchObject({ status: 1, stderr: "main and preview/** do not publish Dev builds.\n", output: "", calls: [] });
    expect(head({ GITHUB_REF: "refs/heads/preview/next" })).toMatchObject({ status: 1, output: "", calls: [] });
    for (const ref of ["refs/tags/v1", "refs/pull/1/merge", ""]) expect(head({ GITHUB_REF: ref }), ref).toMatchObject({ status: 1, stderr: "Only a branch publishes a Dev build; this run is not for a branch.\n", output: "", calls: [] });
  });

  it("checks out and runs every later step, credentials included, only when the head check said publish=true, and hides no failure", () => {
    const s = publish.steps as (Step & { id?: string; if?: string; "continue-on-error"?: boolean })[];
    expect(s[0]).toMatchObject({ id: "head", env: { GH_TOKEN: "${{ github.token }}" } });
    expect(normalizeRun(s[0]!.run!)).toBe(DEV_RUNS[0]);
    expect(s[0]!.if).toBeUndefined();
    for (const later of s.slice(1)) expect(later.if, later.name ?? later.uses ?? later.run).toBe("steps.head.outputs.publish == 'true'");
    expect(s[1]!.uses?.startsWith("actions/checkout@")).toBe(true);
    // No step and no job of a workflow that publishes hides a failure.
    for (const name of ["publish-dev.yml", "publish-release.yml"]) expect(readWorkflow(name), name).not.toMatch(/continue-on-error/);
    // The token reaches that one step only.
    expect(JSON.stringify(s.slice(1))).not.toContain("github.token");
  });

  it("requires the Dev role, the region and the bucket before taking credentials", () => {
    const check = DEV_RUNS[4]!;
    expect(runScript(check, { DEV_ROLE_ARN: "r", AWS_REGION_NAME: "r", BUCKET: "b" }).status).toBe(0);
    expect(runScript(check, {}).stderr).toBe("Repository variables not set: DEFINITION_DEV_PUBLISH_ROLE_ARN DEFINITION_AWS_REGION DEFINITION_BUCKET\n");
  });
});

describe("the kit's workflows and free text", () => {
  /** Each script holding an expression, as "<job>: <first line>". Refs,
   *  branch names and commit titles may reach a script only through env. */
  const expressionsInScripts = (source: string): string[] => {
    const wf = parse(source) as { jobs: Record<string, { steps?: { run?: string }[] }> };
    return Object.entries(wf.jobs).flatMap(([job, j]) => (j.steps ?? []).filter((x) => (x.run ?? "").includes("${{")).map((x) => `${job}: ${x.run!.split("\n")[0]}`));
  };

  it("never put an expression into a script", () => {
    for (const name of Object.keys(OWN)) expect(expressionsInScripts(readWorkflow(name)), name).toStrictEqual([]);
  });

  it("would find one", () => {
    expect(expressionsInScripts("jobs:\n  a:\n    steps:\n      - run: |\n          echo ${{ github.head_ref }}\n")).toStrictEqual(["a: echo ${{ github.head_ref }}"]);
  });
});

describe("the npm workflow", () => {
  type Step = { run?: string; uses?: string; with?: Record<string, unknown> };
  const { verify, publish } = (parse(readWorkflow("npm-publish.yml")) as { jobs: Record<string, { needs?: string; environment?: string; steps: Step[] }> }).jobs;
  it("stops a tag whose commit is not on main, before anything else runs", () => {
    expect(verify!.steps[0]).toMatchObject({ uses: expect.stringMatching(/^actions\/checkout@/), with: { "fetch-depth": 0 } });
    expect(publish).toMatchObject({ needs: "verify", environment: "npm" });
    const script = verify!.steps[1]!.run!;
    const dir = mkdtempSync(join(tmpdir(), "illustrations-tag-"));
    try {
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Pat Builder", "-c", "user.email=pat@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();
      const run = () => spawnSync("bash", ["-e", "-c", script], { cwd: dir, encoding: "utf8", env: { ...process.env, GITHUB_REF_NAME: "v1.2.3" } });
      git("init", "--quiet");
      for (const message of ["first", "second"]) git("commit", "--quiet", "--allow-empty", "-m", message);
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      expect(run().status).toBe(0);
      git("checkout", "--quiet", "HEAD~1");
      expect(run().status).toBe(0);
      git("commit", "--quiet", "--allow-empty", "-m", "elsewhere");
      expect(run()).toMatchObject({ status: 1, stderr: expect.stringMatching(/^v1\.2\.3 is at [a-f0-9]{40}, which is not on main\. Not publishing\.$/m) });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/* ---------- a client repository ---------- */

const CALL = "Illustration-innovators/illustrations-kit/.github/workflows";
const clientCi = (version = "1.2.3") => `name: CI
on:
  pull_request:
  push:
    branches:
      - main
permissions: {}
concurrency:
  group: ci-\${{ github.ref }}
  cancel-in-progress: true
jobs:
  ci:
    uses: ${CALL}/client-ci.yml@v${version}
    permissions:
      contents: read
`;
const clientRelease = (version = "1.2.3") => `name: Release
on:
  push:
    branches:
      - main
  workflow_dispatch:
permissions: {}
jobs:
  release:
    if: vars.DEFINITION_PUBLISH_ENABLED == 'true'
    uses: ${CALL}/publish-release.yml@v${version}
    permissions:
      contents: read
      id-token: write
    with:
      role-arn: \${{ vars.DEFINITION_PUBLISH_ROLE_ARN }}
      aws-region: \${{ vars.DEFINITION_AWS_REGION }}
      bucket: \${{ vars.DEFINITION_BUCKET }}
`;

describe("a client repository's workflows", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  /** The problems in a repository with these workflow files, kit 1.2.3. */
  const check = (files: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), "illustrations-workflows-"));
    dirs.push(root);
    mkdirSync(join(root, ".github", "workflows"), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, ".github", "workflows", name), text);
    return checkClientWorkflows(root, clientRules("1.2.3")).map((p) => p.message);
  };
  const withRelease = (change: (text: string) => string) => check({ "ci.yml": clientCi(), "release.yml": change(clientRelease()) });
  const withCi = (change: (text: string) => string) => check({ "ci.yml": change(clientCi()), "release.yml": clientRelease() });
  const replaced = (from: string, to: string) => (text: string) => {
    expect(text).toContain(from);
    return text.replace(from, to);
  };

  it("pass as the two thin callers, with a small job of the repository's own", () => {
    const own = `name: Own
on:
  schedule:
    - cron: "17 9 * * 1"
permissions: {}
jobs:
  a:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: ${CHECKOUT}
      - run: echo hi
`;
    expect(check({ "ci.yml": clientCi(), "release.yml": clientRelease(), "own.yml": own })).toStrictEqual([]);
  });

  it("pass as docs/CLIENT_REPO_SETUP.md shows them, at this kit's version", () => {
    const setup = readFileSync(join(kitRoot, "docs", "CLIENT_REPO_SETUP.md"), "utf8");
    const files = [...setup.matchAll(/### `\.github\/workflows\/([a-z]+\.yml)`\n\n```yaml\n([^]*?)```/g)].map((m) => [m[1]!, m[2]!] as const);
    expect(files.map(([name]) => name)).toStrictEqual(["ci.yml", "release.yml"]);
    const root = mkdtempSync(join(tmpdir(), "illustrations-workflows-"));
    dirs.push(root);
    mkdirSync(join(root, ".github", "workflows"), { recursive: true });
    for (const [name, text] of files) writeFileSync(join(root, ".github", "workflows", name), text);
    expect(checkClientWorkflows(root)).toStrictEqual([]);
    expect(setup).toContain(`"@illustrata/illustrations-kit": "${KIT_VERSION}"`);
  });

  it("must each be called by exactly one job", () => {
    expect(check({ "ci.yml": clientCi() })).toStrictEqual(["no job calls the kit's publish-release.yml; exactly one must (the kit's docs/CLIENT_REPO_SETUP.md)"]);
    expect(check({ "ci.yml": clientCi(), "ci2.yml": clientCi(), "release.yml": clientRelease() })).toStrictEqual(["2 jobs call the kit's client-ci.yml; exactly one must (the kit's docs/CLIENT_REPO_SETUP.md)"]);
    expect(check({})).toStrictEqual(["no workflow files found"]);
  });

  it.each([
    ["another version", "@v1.2.3", "@v1.2.2", /^job release calls publish-release\.yml at "v1\.2\.2", but the installed kit is v1\.2\.3; run npx --no-install illustrations sync$/],
    ["a branch", "@v1.2.3", "@main", /but the installed kit is v1\.2\.3/],
    ["more permissions", "      id-token: write\n", "      id-token: write\n      packages: write\n", /the job that calls publish-release\.yml must have permissions exactly \{"contents":"read","id-token":"write"\}$/],
    ["fewer permissions", "      id-token: write\n", "", /must have permissions exactly/],
    ["permissions for the whole workflow", "permissions: {}\n", "permissions:\n  contents: write\n", /^a workflow that calls publish-release\.yml must have permissions exactly \{\}$/],
    ["secrets passed on", "    with:\n", "    secrets: inherit\n    with:\n", /passes secrets/],
    ["a secret as an input", "vars.DEFINITION_BUCKET", "secrets.DEFINITION_BUCKET", /reads a secret/],
    ["a value written out", "${{ vars.DEFINITION_AWS_REGION }}", "us-east-1", /must have with exactly \{"role-arn":/],
    ["an input left out", "      bucket: ${{ vars.DEFINITION_BUCKET }}\n", "", /must have with exactly \{"role-arn":.*, and may add typecheck-command and test-command$/],
    ["another input", "      bucket: ${{ vars.DEFINITION_BUCKET }}\n", "      bucket: ${{ vars.DEFINITION_BUCKET }}\n      tool-dir: x\n", /^the job that calls publish-release\.yml may not have with "tool-dir"; its with may hold only role-arn, aws-region, bucket, typecheck-command, test-command$/],
    ["no switch", "    if: vars.DEFINITION_PUBLISH_ENABLED == 'true'\n", "", /must have if exactly "vars\.DEFINITION_PUBLISH_ENABLED == 'true'"$/],
    ["another switch", "== 'true'", "!= 'false'", /must have if exactly/],
    ["another branch", "      - main\n", "      - main\n      - staging\n", /must have on exactly \{"push":\{"branches":\["main"\]\},"workflow_dispatch":null\} or \{"push":\{"branches":\["main","preview\/\*\*"\]\},"workflow_dispatch":null\} or \{"push":\{"branches":\["main","preview\/\*\*"\]\}\}$/],
    ["a path filter", "      - main\n", "      - main\n    paths:\n      - products/**\n", /must have on exactly/],
    ["a pull request trigger", "  workflow_dispatch:\n", "  workflow_dispatch:\n  pull_request:\n", /must have on exactly/],
    ["inputs for a manual run", "  workflow_dispatch:\n", "  workflow_dispatch:\n    inputs:\n      a:\n        type: string\n", /must have on exactly/],
    ["concurrency", "permissions: {}\n", "permissions: {}\nconcurrency:\n  group: release\n", /^a workflow that calls publish-release\.yml may not have "concurrency"$/],
    ["environment variables", "permissions: {}\n", "permissions: {}\nenv:\n  A: b\n", /^a workflow that calls publish-release\.yml may not have "env"$/],
    ["a key twice", "permissions: {}\n", "permissions: {}\npermissions: {}\n", /"permissions" appears twice/],
    ["something to wait for", "    with:\n", "    needs: other\n    with:\n", /^the job that calls publish-release\.yml may not have "needs"$/],
    ["another job name", "  release:\n", "  publish:\n", /must have one job, named release \(it has publish\)/],
    ["another job beside it", "jobs:\n", "jobs:\n  other:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n", /must have one job, named release \(it has other, release\)/],
  ])("refuse a publish caller with %s", (_what, from, to, message) => {
    expect(withRelease(replaced(from, to)).join("\n")).toMatch(new RegExp(message.source, "m"));
  });

  it.each([
    ["more permissions", "      contents: read\n", "      contents: write\n", /^the job that calls client-ci\.yml must have permissions exactly \{"contents":"read"\}$/],
    ["an id-token", "      contents: read\n", "      contents: read\n      id-token: write\n", /must have permissions exactly/],
    ["another input", "    permissions:\n", "    with:\n      a: b\n    permissions:\n", /^the job that calls client-ci\.yml may not have with "a"; its with may hold only typecheck-command, test-command$/],
    ["a command that is not text", "    permissions:\n", "    with:\n      test-command:\n        - npm test\n    permissions:\n", /^the job that calls client-ci\.yml: test-command must be text, the command to run$/],
    ["a command from an expression", "    permissions:\n", "    with:\n      test-command: \${{ github.event.pull_request.title }}\n    permissions:\n", /^the job that calls client-ci\.yml: test-command must be the command itself, without \$\{\{ \}\} expressions$/],
    ["inputs that are not a mapping", "    permissions:\n", "    with: npm test\n    permissions:\n", /^the job that calls client-ci\.yml: with must be a mapping; its with may hold only typecheck-command, test-command$/],
    ["a job name of its own, which renames the check", "    permissions:\n", "    name: Checks\n    permissions:\n", /^the job that calls client-ci\.yml may not have "name"$/],
    ["a condition", "    permissions:\n", "    if: github.actor != 'x'\n    permissions:\n", /may not have "if"/],
    ["a renamed job", "  ci:\n", "  checks:\n", /must have one job, named ci \(it has checks\)/],
    ["no pull requests", "  pull_request:\n", "", /^a workflow that calls client-ci\.yml must have on exactly \{"pull_request":null,"push":\{"branches":\["main"\]\}\} or \{"pull_request":null,"push":\{"branches":\["main","preview\/\*\*"\]\}\}$/],
    ["a branches filter", "  pull_request:\n", "  pull_request:\n    branches:\n      - main\n", /must have on exactly/],
    ["a paths filter", "  pull_request:\n", "  pull_request:\n    paths:\n      - products/**\n", /must have on exactly/],
    ["a types filter", "  pull_request:\n", "  pull_request:\n    types:\n      - opened\n", /must have on exactly/],
    ["a path filter on main", "      - main\n", "      - main\n    paths-ignore:\n      - docs/**\n", /must have on exactly/],
    ["a concurrency group that could cancel a publish", "ci-${{ github.ref }}", "illustrations-kit-publish-${{ github.ref }}", /must have concurrency exactly/],
    ["environment variables", "permissions: {}\n", "permissions: {}\nenv:\n  A: b\n", /may not have "env"/],
  ])("refuse a CI caller with %s", (_what, from, to, message) => {
    expect(withCi(replaced(from, to)).join("\n")).toMatch(new RegExp(message.source, "m"));
  });

  it("may use the pdf-ci- concurrency group, for a repository whose screens' CI uses ci-", () => {
    expect(withCi(replaced("group: ci-${{ github.ref }}", "group: pdf-ci-${{ github.ref }}"))).toStrictEqual([]);
    expect(withCi(replaced("group: ci-${{ github.ref }}", "group: ui-ci-${{ github.ref }}"))).toStrictEqual([
      'a workflow that calls client-ci.yml must have concurrency exactly {"group":"ci-${{ github.ref }}","cancel-in-progress":true} or {"group":"pdf-ci-${{ github.ref }}","cancel-in-progress":true}, or none',
    ]);
    expect(withCi(replaced("cancel-in-progress: true", "cancel-in-progress: false"))[0]).toMatch(/must have concurrency exactly/);
  });

  it("may pass the commands for the type check and the tests", () => {
    const commands = "      typecheck-command: npm run pdf:typecheck\n      test-command: npm run pdf:test\n";
    expect(withCi(replaced("    permissions:\n", `    with:\n${commands}    permissions:\n`))).toStrictEqual([]);
    expect(withRelease(replaced("      bucket: ${{ vars.DEFINITION_BUCKET }}\n", `      bucket: \${{ vars.DEFINITION_BUCKET }}\n${commands}`))).toStrictEqual([]);
    expect(withCi(replaced("    permissions:\n", '    with:\n      test-command: "  "\n    permissions:\n'))).toStrictEqual([]);
  });

  it("may name the workflow, order its keys and leave out CI's concurrency", () => {
    expect(withCi((text) => text.replace("name: CI\n", "").replace(/concurrency:\n.*\n.*\n/, ""))).toStrictEqual([]);
    expect(withRelease((text) => `${text.replace("name: Release\n", "").replace("permissions: {}\n", "")}permissions: {}\nname: Publish\n`)).toStrictEqual([]);
  });

  it("refuse any other reusable workflow, and any other job that can hold cloud credentials", () => {
    const job = (body: string) => check({ "ci.yml": clientCi(), "release.yml": clientRelease(), "x.yml": `on:\n  push:\npermissions: {}\njobs:\n  x:\n${body}` });
    expect(job(`    uses: org/repo/.github/workflows/x.yml@${"0".repeat(40)} # v1.0.0\n`)[0]).toMatch(/only the kit.s client-ci\.yml, publish-release\.yml and publish-dev\.yml, and the UI toolkit.s \(@illustrata\/client-sdk\) client-ci\.yml and publish-release\.yml, may be called/);
    expect(job(`    uses: ${CALL}/npm-publish.yml@v1.2.3\n`)[0]).toMatch(/only the kit.s client-ci\.yml, publish-release\.yml and publish-dev\.yml, and the UI toolkit.s \(@illustrata\/client-sdk\) client-ci\.yml and publish-release\.yml, may be called/);
    const credentials = /^job x can hold cloud credentials .*; only a job that calls the kit.s publish-release\.yml, or the UI toolkit.s \(@illustrata\/client-sdk\) publish-release\.yml, may$/;
    expect(job("    runs-on: ubuntu-latest\n    permissions:\n      id-token: write\n    steps:\n      - run: npm ci --ignore-scripts\n")[0]).toMatch(credentials);
    expect(job(`    runs-on: ubuntu-latest\n    steps:\n      - uses: ${AWS}\n`)[0]).toMatch(credentials);
    expect(job("    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n")[0]).toMatch(/not pinned to a full commit SHA/);
  });
});

/* ---------- release channels ---------- */

/** The callers of a repository with release channels: main and preview/**. */
const channelCi = (version = "1.2.3") => clientCi(version).replace("      - main\n", "      - main\n      - preview/**\n");
const channelRelease = (version = "1.2.3") =>
  clientRelease(version)
    .replace("      - main\n", "      - main\n      - preview/**\n")
    .replace("      bucket: ${{ vars.DEFINITION_BUCKET }}\n", "      bucket: ${{ vars.DEFINITION_BUCKET }}\n      preview-role-arn: ${{ vars.DEFINITION_PREVIEW_PUBLISH_ROLE_ARN }}\n");

describe("a client repository's workflows with release channels", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  const repo = (files: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), "illustrations-workflows-channels-"));
    dirs.push(root);
    mkdirSync(join(root, ".github", "workflows"), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, ".github", "workflows", name), text);
    return root;
  };
  const check = (files: Record<string, string>) => checkClientWorkflows(repo(files), clientRules("1.2.3")).map((p) => p.message);
  const withRelease = (change: (text: string) => string) => check({ "pdf-ci.yml": channelCi(), "pdf-release.yml": change(channelRelease()) });
  const on = /^a workflow that calls publish-release\.yml must have on exactly \{"push":\{"branches":\["main"\]\},"workflow_dispatch":null\} or /;
  const exactly = /^the job that calls publish-release\.yml must have with exactly \{"role-arn":"\$\{\{ vars\.DEFINITION_PUBLISH_ROLE_ARN \}\}","aws-region":"\$\{\{ vars\.DEFINITION_AWS_REGION \}\}","bucket":"\$\{\{ vars\.DEFINITION_BUCKET \}\}","preview-role-arn":"\$\{\{ vars\.DEFINITION_PREVIEW_PUBLISH_ROLE_ARN \}\}"\}/;

  it("pass on main and preview/**, with or without a manual run, beside old-style callers", () => {
    expect(check({ "pdf-ci.yml": channelCi(), "pdf-release.yml": channelRelease() })).toStrictEqual([]);
    expect(withRelease((t) => t.replace("  workflow_dispatch:\n", ""))).toStrictEqual([]);
    // Either caller may move on its own: CI on preview branches, publishing from main only.
    expect(check({ "ci.yml": channelCi(), "release.yml": clientRelease() })).toStrictEqual([]);
    expect(check({ "ci.yml": clientCi(), "release.yml": channelRelease() })).toStrictEqual([]);
    // The command inputs still go with either shape.
    expect(withRelease((t) => `${t}      test-command: npm run pdf:test\n`)).toStrictEqual([]);
  });

  it("refuse a main-only publish caller without its manual run, as before", () => {
    expect(check({ "ci.yml": clientCi(), "release.yml": clientRelease().replace("  workflow_dispatch:\n", "") }).join("\n")).toMatch(on);
  });

  it.each([
    ["preview/* (one star)", "      - preview/**\n", "      - preview/*\n"],
    ["one preview branch named", "      - preview/**\n", "      - preview/next\n"],
    ["the branches the other way round", "      - main\n      - preview/**\n", "      - preview/**\n      - main\n"],
    ["any branch", "      - preview/**\n", "      - '**'\n"],
    ["a third branch", "      - preview/**\n", "      - preview/**\n      - staging\n"],
    ["preview branches without main", "      - main\n", ""],
    ["tags", "      - preview/**\n", "      - preview/**\n    tags:\n      - v*\n"],
    ["a path filter", "      - preview/**\n", "      - preview/**\n    paths:\n      - pdf/**\n"],
    ["pull requests", "  workflow_dispatch:\n", "  workflow_dispatch:\n  pull_request:\n"],
    ["branches-ignore", "    branches:\n      - main\n      - preview/**\n", "    branches-ignore:\n      - feature/**\n"],
  ])("refuse a channel publish caller with %s", (_what, from, to) => {
    expect(withRelease((t) => {
      expect(t).toContain(from);
      return t.replace(from, to);
    }).join("\n")).toMatch(new RegExp(on.source, "m"));
  });

  it("refuse flow-style branches", () => {
    expect(withRelease((t) => t.replace("    branches:\n      - main\n      - preview/**\n", "    branches: [main, 'preview/**']\n"))).toContain("uses a flow collection ({ ... } or [ ... ]); write it in block style");
  });

  it("require preview-role-arn, exactly the preview role variable, with preview branches", () => {
    expect(withRelease((t) => t.replace("      preview-role-arn: ${{ vars.DEFINITION_PREVIEW_PUBLISH_ROLE_ARN }}\n", "")).join("\n")).toMatch(new RegExp(exactly.source, "m"));
    // main's role, a literal, or an expression: not the preview role variable.
    for (const value of ["${{ vars.DEFINITION_PUBLISH_ROLE_ARN }}", "arn:aws:iam::000000000000:role/x", "${{ github.ref == 'refs/heads/main' && vars.A || vars.B }}", "${{ vars.DEFINITION_PREVIEW_PUBLISH_ROLE_ARN_2 }}"]) {
      const found = withRelease((t) => t.replace("${{ vars.DEFINITION_PREVIEW_PUBLISH_ROLE_ARN }}", value));
      expect(found, value).toHaveLength(1);
      expect(found[0], value).toMatch(exactly);
    }
  });

  it("refuse the screens' publishing settings in the kit's publish caller (the mirror of the UI guard)", () => {
    const found = withRelease((t) => t.replace("${{ vars.DEFINITION_PREVIEW_PUBLISH_ROLE_ARN }}", "${{ vars.ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN }}"));
    expect(found).toContain("the job that calls publish-release.yml has preview-role-arn from vars.ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN, one of the screens' publishing settings (ILLUSTRATA_*); the kit publishes with its own (DEFINITION_*)");
    expect(found.some((m) => exactly.test(m))).toBe(true);
    const main = check({ "ci.yml": clientCi(), "release.yml": clientRelease().replace("${{ vars.DEFINITION_PUBLISH_ROLE_ARN }}", "${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}") });
    expect(main).toContain("the job that calls publish-release.yml has role-arn from vars.ILLUSTRATA_PUBLISH_ROLE_ARN, one of the screens' publishing settings (ILLUSTRATA_*); the kit publishes with its own (DEFINITION_*)");
  });

  it("refuse preview-role-arn on a caller that runs on main only", () => {
    const release = clientRelease().replace("      bucket: ${{ vars.DEFINITION_BUCKET }}\n", "      bucket: ${{ vars.DEFINITION_BUCKET }}\n      preview-role-arn: ${{ vars.DEFINITION_PREVIEW_PUBLISH_ROLE_ARN }}\n");
    expect(check({ "ci.yml": clientCi(), "release.yml": release })).toStrictEqual([
      "the job that calls publish-release.yml may pass preview-role-arn only when its file also runs on a push to preview/** (on: push: branches: - main - preview/**)",
    ]);
  });

  it("read the inputs against the shape the job's inputs point to when the triggers fit none", () => {
    const found = withRelease((t) => t.replace("      - preview/**\n", "      - preview/*\n"));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(on);
  });

  it("refuse a CI caller on other branches", () => {
    for (const branches of ["      - main\n      - preview/*\n", "      - main\n      - '**'\n", "      - preview/**\n"]) {
      const found = check({ "ci.yml": clientCi().replace("      - main\n", branches), "release.yml": clientRelease() });
      expect(found, branches).toStrictEqual([
        'a workflow that calls client-ci.yml must have on exactly {"pull_request":null,"push":{"branches":["main"]}} or {"pull_request":null,"push":{"branches":["main","preview/**"]}}',
      ]);
    }
  });

  it("say whether the publish caller runs on preview branches", () => {
    expect(publishCallerPreview(repo({ "ci.yml": clientCi(), "release.yml": clientRelease() }))).toBe(false);
    expect(publishCallerPreview(repo({ "ci.yml": channelCi(), "release.yml": clientRelease() }))).toBe(false);
    expect(publishCallerPreview(repo({ "pdf-ci.yml": channelCi(), "pdf-release.yml": channelRelease() }))).toBe(true);
    expect(publishCallerPreview(repo({}))).toBe(false);
  });

  it("pass as docs/CLIENT_REPO_SETUP.md shows them, at this kit's version", () => {
    const setup = readFileSync(join(kitRoot, "docs", "CLIENT_REPO_SETUP.md"), "utf8");
    const files = [...setup.matchAll(/#### `\.github\/workflows\/([a-z-]+\.yml)` with release channels\n\n```yaml\n([^]*?)```/g)].map((m) => [m[1]!, m[2]!] as const);
    expect(files.map(([name]) => name)).toStrictEqual(["pdf-ci.yml", "pdf-release.yml"]);
    const root = repo(Object.fromEntries(files.map(([name, text]) => [name, text.replaceAll("@v<version>", `@v${KIT_VERSION}`)])));
    expect(checkClientWorkflows(root)).toStrictEqual([]);
    expect(publishCallerPreview(root)).toBe(true);
  });
});

/* ---------- a repository that also holds screens ---------- */

const UI_CALL = "Illustration-innovators/client-sdk/.github/workflows";
/** The UI toolkit's CI caller, as its docs/CLIENT_REPO_SETUP.md shows it
 *  (block style). */
const uiCi = (version = "0.4.0") => `name: UI CI
on:
  push:
    branches:
      - main
  pull_request:
permissions:
  contents: read
concurrency:
  group: ui-ci-\${{ github.ref }}
  cancel-in-progress: true
jobs:
  ci:
    uses: ${UI_CALL}/client-ci.yml@v${version}
    permissions:
      contents: read
`;
/** The UI toolkit's publish caller: one job per tool, with inputs this kit
 *  does not read. */
const uiRelease = (version = "0.4.0") => `name: UI Release
on:
  push:
    branches:
      - main
  workflow_dispatch:
permissions:
  contents: read
concurrency:
  group: ui-release-\${{ github.ref }}
  cancel-in-progress: false
jobs:
  release-illustration:
    if: vars.ILLUSTRATA_PUBLISH_ENABLED == 'true'
    uses: ${UI_CALL}/publish-release.yml@v${version}
    permissions:
      contents: read
      id-token: write
    with:
      role-arn: \${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}
      aws-region: \${{ vars.ILLUSTRATA_AWS_REGION }}
      bucket: \${{ vars.ILLUSTRATA_RELEASE_BUCKET }}
      tool-dir: ui/illustration
  release-quotes:
    if: vars.ILLUSTRATA_PUBLISH_ENABLED == 'true'
    uses: ${UI_CALL}/publish-release.yml@v${version}
    permissions:
      contents: read
      id-token: write
    with:
      role-arn: \${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}
      aws-region: \${{ vars.ILLUSTRATA_AWS_REGION }}
      bucket: \${{ vars.ILLUSTRATA_RELEASE_BUCKET }}
      tool-dir: ui/quotes
      an-input-added-later: anything
`;

describe("a repository with the UI toolkit's workflows too", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  const repo = (files: Record<string, string>, pkg: Record<string, unknown> = { devDependencies: { "@illustrata/client-sdk": "0.4.0" } }) => {
    const root = mkdtempSync(join(tmpdir(), "illustrations-workflows-ui-"));
    dirs.push(root);
    mkdirSync(join(root, ".github", "workflows"), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, ".github", "workflows", name), text);
    writeFileSync(join(root, "package.json"), JSON.stringify(pkg));
    return root;
  };
  /** Problems with the kit at 1.2.3 and the UI toolkit as package.json has it. */
  const check = (files: Record<string, string>, pkg?: Record<string, unknown>) => {
    const root = repo(files, pkg);
    return checkClientWorkflows(root, clientRules("1.2.3", uiToolkitVersion(root))).map((p) => p.message);
  };
  const all = (ui: Partial<Record<"ci.yml" | "release.yml" | "ui-ci.yml" | "ui-release.yml", string>> = {}) => ({ "ci.yml": clientCi(), "release.yml": clientRelease(), "ui-ci.yml": uiCi(), "ui-release.yml": uiRelease(), ...ui });

  it("pass with both toolkits' callers, whatever the UI toolkit's inputs", () => {
    expect(check(all())).toStrictEqual([]);
  });

  it("read the UI toolkit's version from the installed copy, else package.json's exact pin", () => {
    const root = repo({}, { dependencies: { "@illustrata/client-sdk": "0.5.1" } });
    expect(uiToolkitVersion(root)).toBe("0.5.1");
    mkdirSync(join(root, "node_modules", "@illustrata", "client-sdk"), { recursive: true });
    writeFileSync(join(root, "node_modules", "@illustrata", "client-sdk", "package.json"), JSON.stringify({ name: "@illustrata/client-sdk", version: "0.5.2" }));
    expect(uiToolkitVersion(root)).toBe("0.5.2");
    expect(uiToolkitVersion(repo({}, { devDependencies: { "@illustrata/client-sdk": "^0.4.0" } }))).toBeNull();
    expect(uiToolkitVersion(repo({}, {}))).toBeNull();
  });

  it("the default rules read the repository's UI toolkit", () => {
    const root = repo({ "ci.yml": clientCi(KIT_VERSION), "release.yml": clientRelease(KIT_VERSION), "ui-ci.yml": uiCi(), "ui-release.yml": uiRelease() });
    expect(checkClientWorkflows(root)).toStrictEqual([]);
  });

  it("refuse a UI toolkit call at another tag, or without the UI toolkit", () => {
    expect(check(all({ "ui-ci.yml": uiCi("0.3.0") }))).toStrictEqual([`job ci calls the UI toolkit's client-ci.yml at "v0.3.0", but the installed UI toolkit is v0.4.0; call it at @v0.4.0 (the UI toolkit's sync keeps the tags in step)`]);
    expect(check(all({ "ui-ci.yml": uiCi().replace("@v0.4.0", "@main") }))[0]).toMatch(/at "main", but the installed UI toolkit is v0\.4\.0/);
    expect(check(all(), {})).toStrictEqual([
      "job ci calls the UI toolkit's client-ci.yml, but package.json does not list @illustrata/client-sdk at an exact version; install it (npm install --save-dev --save-exact @illustrata/client-sdk@<version>) so the call's tag can be checked",
      "job release-illustration calls the UI toolkit's publish-release.yml, but package.json does not list @illustrata/client-sdk at an exact version; install it (npm install --save-dev --save-exact @illustrata/client-sdk@<version>) so the call's tag can be checked",
      "job release-quotes calls the UI toolkit's publish-release.yml, but package.json does not list @illustrata/client-sdk at an exact version; install it (npm install --save-dev --save-exact @illustrata/client-sdk@<version>) so the call's tag can be checked",
    ]);
  });

  it("refuse the UI toolkit's other workflows and anything else", () => {
    const screenshots = uiCi().replace("client-ci.yml", "pr-screenshots.yml");
    expect(check(all({ "ui-ci.yml": screenshots }))).toStrictEqual([
      `job ci calls "${UI_CALL}/pr-screenshots.yml@v0.4.0"; only the kit's client-ci.yml, publish-release.yml and publish-dev.yml, and the UI toolkit's (@illustrata/client-sdk) client-ci.yml and publish-release.yml, may be called, because this check cannot see what another one runs; the UI toolkit's client-ci.yml takes the screenshots, so call that instead`,
    ]);
    expect(check(all({ "ui-ci.yml": uiCi().replace(`${UI_CALL}/`, "Illustration-innovators/client-sdk-fork/.github/workflows/") }))[0]).toMatch(/may be called, because this check cannot see what another one runs$/);
  });

  it("refuse secrets, unknown job keys, and credentials on the CI call", () => {
    const withSecrets = uiCi().replace("    permissions:\n      contents: read\n", "    permissions:\n      contents: read\n    secrets: inherit\n");
    expect(check(all({ "ui-ci.yml": withSecrets }))).toContain("passes secrets; these workflows take no secrets");
    expect(check(all({ "ui-release.yml": uiRelease().replace("tool-dir: ui/quotes", "tool-dir: \${{ secrets.X }}") }))).toContain("reads a secret; these workflows take no secrets");
    expect(check(all({ "ui-ci.yml": uiCi().replace("    permissions:\n      contents: read\n", "    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n") }))).toStrictEqual([`the job that calls the UI toolkit's client-ci.yml may not have "runs-on"`]);
    expect(check(all({ "ui-ci.yml": uiCi().replace("      contents: read\n", "      contents: read\n      id-token: write\n") }))).toStrictEqual(["job ci calls the UI toolkit's client-ci.yml, which holds no cloud credentials; it may not have id-token: write"]);
    expect(check(all({ "ui-ci.yml": uiCi().replace("    permissions:\n      contents: read\n", "    permissions: write-all\n") }))).toStrictEqual(["write-all is not allowed; grant each permission by name"]);
    expect(check(all({ "ui-release.yml": uiRelease().replace("permissions:\n  contents: read\n", "permissions:\n  contents: read\n  id-token: write\n") }))).toStrictEqual(["id-token is granted at workflow level; grant it only on the job that assumes a role"]);
  });

  it("hold a UI publish call's file to a push to main, and optionally a manual run", () => {
    const triggers = "on:\n  push:\n    branches:\n      - main\n  workflow_dispatch:\n";
    const only = "the UI toolkit's publish-release.yml must run only on a push to main (on: push: branches: - main), or to main and preview/** (branches: - main - preview/**), or to the Dev branches (branches: - '**' - '!main' - '!preview/**' - '!gh-readonly-queue/**' - '!dependabot/**' - '!renovate/**'), and may add workflow_dispatch; nothing else";
    const message = `a workflow that calls ${only}`;
    expect(check(all({ "ui-release.yml": uiRelease().replace(triggers, "on:\n  push:\n    branches:\n      - main\n") }))).toStrictEqual([]);
    expect(check(all({ "ui-release.yml": uiRelease().replace(triggers, `${triggers}  pull_request:\n`) }))).toStrictEqual([message]);
    expect(check(all({ "ui-release.yml": uiRelease().replace(triggers, `${triggers}  schedule:\n    - cron: "0 0 * * *"\n`) }))).toStrictEqual([message]);
    expect(check(all({ "ui-release.yml": uiRelease().replace(triggers, "on:\n  workflow_dispatch:\n") }))).toStrictEqual([message]);
    expect(check(all({ "ui-release.yml": uiRelease().replace(triggers, "on:\n  push:\n    branches:\n      - main\n      - staging\n  workflow_dispatch:\n") }))).toStrictEqual([message]);
    expect(check(all({ "ui-release.yml": uiRelease().replace(triggers, "on:\n  push:\n    branches:\n      - main\n    paths:\n      - ui/**\n  workflow_dispatch:\n") }))).toStrictEqual([message]);
    // The CI call keeps its pull requests.
    expect(check(all({ "ui-ci.yml": uiCi().replace("  pull_request:\n", "  pull_request:\n  schedule:\n    - cron: \"0 0 * * *\"\n") }))).toStrictEqual([]);
  });

  it("pass the UI toolkit's documented callers with release channels, as its docs/CLIENT_REPO_SETUP.md writes them (quoted branch pattern)", () => {
    const ci = `name: UI CI
on:
  push:
    branches:
      - main
      - 'preview/**'
  pull_request:
permissions:
  contents: read
concurrency:
  group: ui-ci-\${{ github.ref }}
  cancel-in-progress: true
jobs:
  ci:
    uses: ${UI_CALL}/client-ci.yml@v0.6.0
    permissions:
      contents: read
    with:
      ci-command: npm run ui:ci
`;
    const release = `name: UI Release
on:
  push:
    branches:
      - main
      - 'preview/**'
  workflow_dispatch:
permissions:
  contents: read
concurrency:
  group: ui-release-\${{ github.ref }}
  cancel-in-progress: false
jobs:
  release-illustration:
    if: vars.ILLUSTRATA_PUBLISH_ENABLED == 'true'
    uses: ${UI_CALL}/publish-release.yml@v0.6.0
    permissions:
      contents: read
      id-token: write
    with:
      role-arn: \${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}
      preview-role-arn: \${{ vars.ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN }}
      aws-region: \${{ vars.ILLUSTRATA_AWS_REGION }}
      bucket: \${{ vars.ILLUSTRATA_RELEASE_BUCKET }}
      tool-dir: ui/illustration
      ci-command: npm run ui:ci
`;
    const pkg = { devDependencies: { "@illustrata/client-sdk": "0.6.0" } };
    expect(check({ "pdf-ci.yml": channelCi(), "pdf-release.yml": channelRelease(), "ui-ci.yml": ci, "ui-release.yml": release }, pkg)).toStrictEqual([]);
    expect(check({ "ci.yml": clientCi(), "release.yml": clientRelease(), "ui-ci.yml": ci, "ui-release.yml": release }, pkg)).toStrictEqual([]);
  });

  it("hold a UI publish call's file to main and preview/** too, for release channels", () => {
    const triggers = "on:\n  push:\n    branches:\n      - main\n  workflow_dispatch:\n";
    const channels = (to: string) => uiRelease().replace(triggers, to).replace("      tool-dir: ui/illustration\n", "      tool-dir: ui/illustration\n      preview-role-arn: ${{ vars.ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN }}\n");
    expect(check(all({ "ui-release.yml": channels("on:\n  push:\n    branches:\n      - main\n      - preview/**\n  workflow_dispatch:\n") }))).toStrictEqual([]);
    expect(check(all({ "ui-release.yml": channels("on:\n  push:\n    branches:\n      - main\n      - preview/**\n") }))).toStrictEqual([]);
    const message = "a workflow that calls the UI toolkit's publish-release.yml must run only on a push to main (on: push: branches: - main), or to main and preview/** (branches: - main - preview/**), or to the Dev branches (branches: - '**' - '!main' - '!preview/**' - '!gh-readonly-queue/**' - '!dependabot/**' - '!renovate/**'), and may add workflow_dispatch; nothing else";
    for (const branches of ["      - main\n      - preview/*\n", "      - preview/**\n", "      - main\n      - preview/**\n      - staging\n", "      - preview/**\n      - main\n"]) {
      expect(check(all({ "ui-release.yml": channels(`on:\n  push:\n    branches:\n${branches}`) })), branches).toStrictEqual([message]);
    }
    // The PDF side's preview role is refused like its other settings.
    expect(check(all({ "ui-release.yml": channels(triggers).replace("ILLUSTRATA_PREVIEW_PUBLISH_ROLE_ARN", "DEFINITION_PREVIEW_PUBLISH_ROLE_ARN") }))).toStrictEqual([
      "job release-illustration calls the UI toolkit's publish-release.yml with preview-role-arn from vars.DEFINITION_PREVIEW_PUBLISH_ROLE_ARN, one of the PDF products' publishing settings (DEFINITION_*); the UI toolkit publishes with its own (ILLUSTRATA_*)",
    ]);
    // Both toolkits with channels in one repository.
    expect(check(all({ "ci.yml": channelCi(), "release.yml": channelRelease(), "ui-release.yml": channels("on:\n  push:\n    branches:\n      - main\n      - preview/**\n  workflow_dispatch:\n") }))).toStrictEqual([]);
  });

  it("refuse a UI publish call given the PDF products' publishing settings, however it is written", () => {
    const set = (to: string) => uiRelease().replace("tool-dir: ui/quotes", `tool-dir: ${to}`);
    const notLiteral = "job release-quotes calls the UI toolkit's publish-release.yml with tool-dir that is neither literal text nor exactly ${{ vars.<NAME> }}; write each input as one or the other, so the check can see it is not a DEFINITION_* variable";
    expect(check(all({ "ui-release.yml": uiRelease().replace("ILLUSTRATA_PUBLISH_ROLE_ARN", "DEFINITION_PUBLISH_ROLE_ARN") }))).toStrictEqual([
      "job release-illustration calls the UI toolkit's publish-release.yml with role-arn from vars.DEFINITION_PUBLISH_ROLE_ARN, one of the PDF products' publishing settings (DEFINITION_*); the UI toolkit publishes with its own (ILLUSTRATA_*)",
    ]);
    expect(check(all({ "ui-release.yml": set("${{ vars.definition_bucket }}") }))[0]).toMatch(/with tool-dir from vars\.definition_bucket, one of the PDF products' publishing settings/);
    expect(check(all({ "ui-release.yml": set("${{vars.ILLUSTRATA_TOOL}}") }))).toStrictEqual([]);
    expect(check(all({ "ui-release.yml": set("\"${{ vars[format('{0}{1}', 'DEFINITION', '_BUCKET')] }}\"") }))).toStrictEqual([notLiteral]);
    expect(check(all({ "ui-release.yml": set("${{ toJSON(vars) }}") }))).toStrictEqual([notLiteral]);
    expect(check(all({ "ui-release.yml": set("${{ needs.prep.outputs.bucket }}") }))).toStrictEqual([notLiteral]);
    expect(check(all({ "ui-release.yml": set("ui/${{ vars.X }}") }))).toStrictEqual([notLiteral]);
    const matrix = uiRelease().replace("tool-dir: ui/quotes", "tool-dir: ${{ matrix.dir }}").replace(
      "  release-quotes:\n",
      "  release-quotes:\n    strategy:\n      matrix:\n        dir:\n          - ${{ vars.DEFINITION_BUCKET }}\n",
    );
    expect(check(all({ "ui-release.yml": matrix }))).toStrictEqual([
      "job release-quotes calls the UI toolkit's publish-release.yml with a strategy that names a DEFINITION_* variable, one of the PDF products' publishing settings",
      notLiteral,
    ]);
  });

  it("quote what they refuse, so a block scalar's line break shows", () => {
    expect(check(all({ "ui-ci.yml": uiCi().replace(`    uses: ${UI_CALL}/client-ci.yml@v0.4.0\n`, `    uses: |\n      ${UI_CALL}/client-ci.yml@v0.4.0\n`) }))).toStrictEqual([
      `job ci calls the UI toolkit's client-ci.yml at "v0.4.0\\n", but the installed UI toolkit is v0.4.0; call it at @v0.4.0 (the UI toolkit's sync keeps the tags in step)`,
    ]);
  });

  it("keep refusing flow-style YAML in the UI toolkit's callers", () => {
    expect(check(all({ "ui-ci.yml": uiCi().replace("    branches:\n      - main\n", "    branches: [main]\n") }))).toStrictEqual(["uses a flow collection ({ ... } or [ ... ]); write it in block style"]);
  });

  it("keep the kit's own callers alone in their files, and exactly one of each", () => {
    const mixed = `${clientCi()}  ui:\n    uses: ${UI_CALL}/client-ci.yml@v0.4.0\n    permissions:\n      contents: read\n`;
    expect(check({ "ci.yml": mixed, "release.yml": clientRelease() })).toStrictEqual([
      "a workflow that calls client-ci.yml must have one job, named ci (it has ci, ui); put other jobs in a workflow of their own",
    ]);
    expect(check({ "ui-ci.yml": uiCi(), "ui-release.yml": uiRelease() })).toStrictEqual([
      "no job calls the kit's client-ci.yml; exactly one must (the kit's docs/CLIENT_REPO_SETUP.md)",
      "no job calls the kit's publish-release.yml; exactly one must (the kit's docs/CLIENT_REPO_SETUP.md)",
    ]);
  });
});

/* ---------- the Dev caller ---------- */

/** The Dev caller, as docs/CLIENT_REPO_SETUP.md shows it. */
const devRelease = (version = "1.2.3") => `name: PDF Dev
on:
  push:
    branches:
      - '**'
      - '!main'
      - '!preview/**'
      - '!gh-readonly-queue/**'
      - '!dependabot/**'
      - '!renovate/**'
  workflow_dispatch:
permissions: {}
jobs:
  dev-release:
    if: vars.DEFINITION_PUBLISH_ENABLED == 'true' && github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/heads/preview/')
    uses: ${CALL}/publish-dev.yml@v${version}
    permissions:
      contents: read
      id-token: write
    with:
      dev-role-arn: \${{ vars.DEFINITION_DEV_PUBLISH_ROLE_ARN }}
      aws-region: \${{ vars.DEFINITION_AWS_REGION }}
      bucket: \${{ vars.DEFINITION_BUCKET }}
`;

describe("a client repository's Dev caller", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  const repo = (files: Record<string, string>, pkg?: Record<string, unknown>) => {
    const root = mkdtempSync(join(tmpdir(), "illustrations-workflows-dev-"));
    dirs.push(root);
    mkdirSync(join(root, ".github", "workflows"), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, ".github", "workflows", name), text);
    if (pkg) writeFileSync(join(root, "package.json"), JSON.stringify(pkg));
    return root;
  };
  const check = (files: Record<string, string>) => checkClientWorkflows(repo(files), clientRules("1.2.3")).map((p) => p.message);
  const withDev = (change: (text: string) => string) => check({ "ci.yml": clientCi(), "release.yml": clientRelease(), "dev.yml": change(devRelease()) });
  const on = /^a workflow that calls publish-dev\.yml must have on exactly \{"push":\{"branches":\["\*\*","!main","!preview\/\*\*","!gh-readonly-queue\/\*\*","!dependabot\/\*\*","!renovate\/\*\*"\]\},"workflow_dispatch":null\} or /m;

  it("is optional, and passes beside the main and channel callers, with or without a manual run and the command inputs", () => {
    expect(DEV_BRANCHES).toStrictEqual(["**", "!main", "!preview/**", "!gh-readonly-queue/**", "!dependabot/**", "!renovate/**"]);
    expect(check({ "ci.yml": clientCi(), "release.yml": clientRelease() })).toStrictEqual([]);
    expect(withDev((t) => t)).toStrictEqual([]);
    expect(withDev((t) => t.replace("  workflow_dispatch:\n", ""))).toStrictEqual([]);
    expect(withDev((t) => `${t}      test-command: npm run pdf:test\n`)).toStrictEqual([]);
    expect(check({ "ci.yml": channelCi(), "release.yml": channelRelease(), "dev.yml": devRelease() })).toStrictEqual([]);
  });

  it.each([
    ["a path filter", "      - '!renovate/**'\n", "      - '!renovate/**'\n    paths:\n      - pdf/**\n"],
    ["tags", "      - '!renovate/**'\n", "      - '!renovate/**'\n    tags:\n      - v*\n"],
    ["main", "      - '!main'\n", ""],
    ["preview branches", "      - '!preview/**'\n", ""],
    ["the merge queue's branches", "      - '!gh-readonly-queue/**'\n", ""],
    ["the bots' branches", "      - '!dependabot/**'\n", ""],
    ["another order", "      - '!dependabot/**'\n      - '!renovate/**'\n", "      - '!renovate/**'\n      - '!dependabot/**'\n"],
    ["branches-ignore", "    branches:\n", "    branches-ignore:\n"],
    ["pull requests", "  workflow_dispatch:\n", "  workflow_dispatch:\n  pull_request:\n"],
    ["pull_request_target", "  workflow_dispatch:\n", "  workflow_dispatch:\n  pull_request_target:\n"],
  ])("refuses %s", (_what, from, to) => {
    expect(withDev((t) => {
      expect(t).toContain(from);
      return t.replace(from, to);
    }).join("\n")).toMatch(/publish-dev\.yml must have on exactly|pull_request_target/);
  });

  it("refuses flow-style branches", () => {
    expect(withDev((t) => t.replace(/    branches:\n(      - .*\n)+/, "    branches: ['**', '!main', '!preview/**', '!gh-readonly-queue/**', '!dependabot/**', '!renovate/**']\n"))).toContain("uses a flow collection ({ ... } or [ ... ]); write it in block style");
    expect(withDev((t) => t.replace("      - '!main'\n", "      - '!mainx'\n")).join("\n")).toMatch(on);
  });

  it("requires exactly the Dev role variable, the region and the bucket", () => {
    for (const value of ["${{ vars.DEFINITION_PUBLISH_ROLE_ARN }}", "${{ vars.DEFINITION_PREVIEW_PUBLISH_ROLE_ARN }}", "arn:aws:iam::000000000000:role/x-dev", "${{ github.ref_name }}"]) {
      expect(withDev((t) => t.replace("${{ vars.DEFINITION_DEV_PUBLISH_ROLE_ARN }}", value)).join("\n"), value).toMatch(/the job that calls publish-dev\.yml must have with exactly/);
    }
    expect(withDev((t) => t.replace("${{ vars.DEFINITION_DEV_PUBLISH_ROLE_ARN }}", "${{ vars.ILLUSTRATA_DEV_PUBLISH_ROLE_ARN }}"))).toContain(
      "the job that calls publish-dev.yml has dev-role-arn from vars.ILLUSTRATA_DEV_PUBLISH_ROLE_ARN, one of the screens' publishing settings (ILLUSTRATA_*); the kit publishes with its own (DEFINITION_*)",
    );
    expect(withDev((t) => t.replace("      bucket:", "      preview-role-arn: ${{ vars.DEFINITION_PREVIEW_PUBLISH_ROLE_ARN }}\n      bucket:")).join("\n")).toMatch(/may pass preview-role-arn only when/);
  });

  it("must be alone in its file, named dev-release, with the job's switch and permissions, at the kit's version", () => {
    expect(withDev((t) => t.replace("  dev-release:", "  release:")).join("\n")).toMatch(/must have one job, named dev-release/);
    expect(withDev((t) => t.replace("@v1.2.3", "@v1.2.2")).join("\n")).toMatch(/calls publish-dev\.yml at "v1\.2\.2", but the installed kit is v1\.2\.3/);
    expect(withDev((t) => t.replace("      id-token: write\n", "")).join("\n")).toMatch(/must have permissions exactly/);
    expect(withDev((t) => t.replace("    if: vars.DEFINITION_PUBLISH_ENABLED == 'true' && github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/heads/preview/')\n", "")).join("\n")).toMatch(/must have if exactly/);
    expect(withDev((t) => t.replace(" && github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/heads/preview/')", "")).join("\n")).toMatch(/must have if exactly/);
    expect(withDev((t) => t.replace("permissions: {}\n", "permissions: {}\nconcurrency:\n  group: dev\n")).join("\n")).toMatch(/may not have "concurrency"/);
  });

  it("is called by at most one job", () => {
    expect(check({ "ci.yml": clientCi(), "release.yml": clientRelease(), "dev.yml": devRelease(), "dev2.yml": devRelease() })).toStrictEqual([
      "2 jobs call the kit's publish-dev.yml; at most one may (the kit's docs/CLIENT_REPO_SETUP.md)",
    ]);
  });

  it("tells doctor the repository publishes Dev builds", () => {
    expect(publishCallerDev(repo({ "release.yml": clientRelease() }))).toBe(false);
    expect(publishCallerDev(repo({ "release.yml": clientRelease(), "dev.yml": devRelease() }))).toBe(true);
  });

  it("passes as docs/CLIENT_REPO_SETUP.md shows it, at this kit's version", () => {
    const setup = readFileSync(join(kitRoot, "docs", "CLIENT_REPO_SETUP.md"), "utf8");
    const files = [...setup.matchAll(/#### `\.github\/workflows\/([a-z-]+\.yml)` for Dev builds\n\n```yaml\n([^]*?)```/g)].map((m) => [m[1]!, m[2]!] as const);
    expect(files.map(([name]) => name)).toStrictEqual(["pdf-dev.yml"]);
    const root = repo({ "ci.yml": clientCi(KIT_VERSION), "release.yml": clientRelease(KIT_VERSION), ...Object.fromEntries(files.map(([name, text]) => [name, text.replaceAll("@v<version>", `@v${KIT_VERSION}`)])) });
    expect(checkClientWorkflows(root)).toStrictEqual([]);
    expect(publishCallerDev(root)).toBe(true);
  });

  it("passes the UI toolkit's documented Dev caller (its docs/CLIENT_REPO_SETUP.md, ui-dev.yml)", () => {
    const uiDev = `name: UI Dev build
on:
  push:
    branches:
      - '**'
      - '!main'
      - '!preview/**'
      - '!gh-readonly-queue/**'
      - '!dependabot/**'
      - '!renovate/**'
  workflow_dispatch:
permissions:
  contents: read
jobs:
  dev-illustration:
    if: vars.ILLUSTRATA_PUBLISH_ENABLED == 'true' && github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/heads/preview/')
    uses: ${UI_CALL}/publish-release.yml@v0.8.0
    permissions:
      contents: read
      id-token: write
    with:
      role-arn: \${{ vars.ILLUSTRATA_PUBLISH_ROLE_ARN }}
      dev-role-arn: \${{ vars.ILLUSTRATA_DEV_PUBLISH_ROLE_ARN }}
      aws-region: \${{ vars.ILLUSTRATA_AWS_REGION }}
      bucket: \${{ vars.ILLUSTRATA_RELEASE_BUCKET }}
      tool-dir: ui/illustration
      ci-command: npm run ui:ci
`;
    const root = repo({ "ci.yml": clientCi(), "release.yml": clientRelease(), "pdf-dev.yml": devRelease(), "ui-dev.yml": uiDev }, { devDependencies: { "@illustrata/client-sdk": "0.8.0" } });
    expect(checkClientWorkflows(root, clientRules("1.2.3", uiToolkitVersion(root))).map((p) => p.message)).toStrictEqual([]);
  });

  it("lets the UI toolkit's publish caller run on the Dev branches too", () => {
    const uiDev = uiRelease().replace("    branches:\n      - main\n", `    branches:\n${DEV_BRANCHES.map((b) => `      - '${b}'\n`).join("")}`);
    const root = repo({ "ci.yml": clientCi(), "release.yml": clientRelease(), "dev.yml": devRelease(), "ui-ci.yml": uiCi(), "ui-release.yml": uiRelease(), "ui-dev.yml": uiDev }, { devDependencies: { "@illustrata/client-sdk": "0.4.0" } });
    expect(checkClientWorkflows(root, clientRules("1.2.3", uiToolkitVersion(root))).map((p) => p.message)).toStrictEqual([]);
    const wrong = repo({ "ci.yml": clientCi(), "release.yml": clientRelease(), "ui-ci.yml": uiCi(), "ui-dev.yml": uiDev.replace("      - '!main'\n", "") }, { devDependencies: { "@illustrata/client-sdk": "0.4.0" } });
    expect(checkClientWorkflows(wrong, clientRules("1.2.3", uiToolkitVersion(wrong))).map((p) => p.message).join("\n")).toMatch(/must run only on a push to main/);
  });
});
