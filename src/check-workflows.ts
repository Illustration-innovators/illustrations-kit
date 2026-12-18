/* Checks GitHub workflows, with a YAML parser. Two sets of rules share it:

   - a client repository's workflows (`illustrations check-workflows`,
     clientRules): thin callers of the kit's reusable workflows, and any
     small job of the repository's own;
   - the kit's own workflows, which the kit's tests hold to an allowlist of
     every command a job that can hold credentials runs
     (tests/workflows.test.ts).

   In both:
   - every action is pinned to a full commit SHA with a "# vX.Y.Z" comment;
   - id-token is never granted at workflow level, and write-all is never
     granted anywhere;
   - no secrets are read, passed or taken;
   - the kit's command is run with npx --no-install;
   - no pull_request_target trigger;
   - no key appears twice in one mapping (GitHub rejects the file).

   A client repository:
   - calls client-ci.yml and publish-release.yml from one workflow file
     each, which is exactly as docs/CLIENT_REPO_SETUP.md shows it (CALLERS):
     triggers without filters, permissions, switch, inputs, the one job and
     its name. Only the workflow's own name is free, and the optional
     typecheck-command and test-command inputs (COMMAND_INPUTS), literal
     text the uncredentialed job runs. Each caller has two shapes: on main
     only, and, for release channels (src/channels.ts), on main and
     preview/** too; a publish caller of the second shape also passes
     preview-role-arn, exactly ${{ vars.DEFINITION_PREVIEW_PUBLISH_ROLE_ARN }};
   - may also call publish-dev.yml, the Dev channel's, from one workflow
     file of its own, on a push to every other branch (DEV_BRANCHES, no
     path filter) and optionally by hand, passing dev-role-arn exactly
     ${{ vars.DEFINITION_DEV_PUBLISH_ROLE_ARN }};
   - calls them at the installed kit's tag, v<version>;
   - may also call the UI toolkit's (@illustrata/client-sdk) two documented
     reusable workflows, client-ci.yml and publish-release.yml (UI_WORKFLOWS),
     at the installed UI toolkit's tag, from as many jobs as it likes, so
     that screens and PDF products can share one repository. Their inputs
     (with) are the UI toolkit's to define, and a change to them must not
     need a release of this kit, so only one is read: a publish call may not
     be given a DEFINITION_* variable (the PDF side's role, region, bucket
     or switch). The rest checked: the call's ref, its job's keys, its
     permissions (no secrets, no id-token on the CI call), and a publish
     call's file runs only on a push to main (or to main and preview/**,
     or to the Dev channel's branches, DEV_BRANCHES) and, optionally, by
     hand;
   - calls no other reusable workflow;
   - has no other job that can hold cloud credentials (id-token: write,
     configure-aws-credentials or role-to-assume).

   In the kit, on a job that can hold credentials, every run step is exactly
   one of the listed scripts, and no step sets an environment variable other
   than those listed, or a working directory. Anything else is refused,
   however harmless it looks: a shell can hide what it runs in too many ways
   (`npm ci --ignore-scripts --no-ignore-scripts`, `$CMD ci`, `\npm ci`,
   `${{ matrix.cmd }}`, NODE_OPTIONS) for a reading of the command to be
   trusted. The commands are also read one by one, for clearer messages:
   `npm ci` and the other npm installs need a bare --ignore-scripts, and
   npx needs --no-install.

   The check fails closed: anything it does not understand is a problem, not
   a pass. So it refuses, wherever they appear:
   - YAML it does not read the same way GitHub does, or that hides
     structure: parse errors, more than one document, anchors and aliases,
     explicit tags, and flow collections that are not empty (`{ ... }`,
     `[ ... ]`; write lists and mappings in block style);
   - keys it does not know at the top level, on a job or on a step,
     `defaults`, and a step `shell` other than bash;
   - local actions (`uses: ./...`), Docker actions (`docker://`), `container`
     and `services`, and any other reusable workflow: it cannot see what
     they run;
   - permissions written as a single word (`write-all`, `read-all`);
   - on a credentialed job: a line continued with a backslash, a package
     manager run anywhere but at the start of a command (`sudo npm ...`,
     `bash -c "npm ..."`, `$(npm ...)`), a command wrapper (sudo, env, eval,
     a shell, xargs, ...), an option before npm's command (`npm --prefix .
     ci`), `--ignore-scripts` with a value, an environment assignment in
     front of a package manager, npm settings in `env` (NPM_CONFIG_*), and
     yarn, pnpm, bun and corepack. */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readPackageJson } from "./root.ts";
import { isMap, isScalar, isSeq, LineCounter, parseAllDocuments, visit, type Document, type Node, type Pair, type YAMLMap } from "yaml";
import { isObject } from "./json.ts";
import { CLIENT_CI_WORKFLOW, DEV_PUBLISH_WORKFLOW, EXACT_VERSION, PUBLISH_WORKFLOW, workflowRef } from "./package.ts";
import { DEV_ROLE_VARIABLE, MAIN_BRANCH, PREVIEW_BRANCH_FILTER, PREVIEW_ROLE_VARIABLE } from "./channels.ts";

export interface WorkflowProblem {
  file: string;
  line: number;
  message: string;
}

const PINNED_USES = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[0-9a-f]{40}$/;
const VERSION_COMMENT = /^v\d+\.\d+\.\d+$/;

const TOP_KEYS = new Set(["name", "run-name", "on", "permissions", "concurrency", "env", "jobs"]);
const JOB_KEYS = new Set(["name", "needs", "if", "runs-on", "environment", "permissions", "steps", "concurrency", "timeout-minutes", "outputs", "env", "continue-on-error", "strategy"]);
const STEP_KEYS = new Set(["name", "id", "if", "uses", "with", "run", "env", "shell", "working-directory", "continue-on-error", "timeout-minutes"]);
const TRIGGERS = new Set(["push", "pull_request", "workflow_dispatch", "schedule"]);
const PERMISSION_SCOPES = new Set([
  "actions", "attestations", "checks", "contents", "deployments", "discussions", "id-token", "issues", "models",
  "packages", "pages", "pull-requests", "repository-projects", "security-events", "statuses",
]);

/** What a set of workflows may do, beyond the rules they all keep. */
export interface WorkflowRules {
  /** The exact scripts and step environment variables of a job that can
   *  hold credentials. null: no job may hold them. */
  credentialed: { runs: readonly string[]; env: readonly string[] } | null;
  /** The tag at which jobs may call the kit's reusable workflows. null: no
   *  reusable workflow may be called. */
  callsAt: string | null;
  /** True for a reusable workflow (the workflow_call trigger). */
  reusable: boolean;
  /** The tag at which jobs may call the UI toolkit's two documented
   *  reusable workflows (UI_WORKFLOWS): v<installed UI toolkit version>.
   *  null or left out: the repository has no UI toolkit, so they may not be
   *  called. */
  uiCallsAt?: string | null;
}

/** The UI toolkit, whose two documented reusable workflows a client
 *  repository may call besides the kit's. */
export const UI_TOOLKIT_NAME = "@illustrata/client-sdk";
export const UI_WORKFLOW_PREFIX = "Illustration-innovators/client-sdk/.github/workflows/";
/** Every UI toolkit workflow a client repository may call, without its
 *  @ref, and whether its job may hold cloud credentials (publishing). */
export const UI_WORKFLOWS: readonly { workflow: string; credentials: boolean }[] = [
  { workflow: `${UI_WORKFLOW_PREFIX}client-ci.yml`, credentials: false },
  { workflow: `${UI_WORKFLOW_PREFIX}publish-release.yml`, credentials: true },
];
/** The keys a job that calls a UI toolkit workflow may have. secrets has
 *  its own message. */
const UI_CALLER_KEYS = new Set(["name", "if", "needs", "uses", "with", "permissions", "strategy", "concurrency"]);

const ALLOWED_CALLS = "only the kit's client-ci.yml, publish-release.yml and publish-dev.yml, and the UI toolkit's (@illustrata/client-sdk) client-ci.yml and publish-release.yml, may be called";

/** The UI toolkit version the repository has: the installed copy's
 *  (node_modules at the root), else package.json's exact pin; null when
 *  it has neither. */
export function uiToolkitVersion(repoRoot: string): string | null {
  const installed = readPackageJson(join(repoRoot, "node_modules", ...UI_TOOLKIT_NAME.split("/")))?.version;
  if (typeof installed === "string" && EXACT_VERSION.test(installed)) return installed;
  const pkg = readPackageJson(repoRoot) ?? {};
  for (const field of ["devDependencies", "dependencies"]) {
    const deps = pkg[field];
    const pin = isObject(deps) ? deps[UI_TOOLKIT_NAME] : undefined;
    if (typeof pin === "string" && EXACT_VERSION.test(pin)) return pin;
  }
  return null;
}

/** A client repository's rules, for an installed kit version and, when
 *  the repository has one, UI toolkit version. */
export const clientRules = (version?: string, uiVersion: string | null = null): WorkflowRules => ({
  credentialed: null,
  callsAt: workflowRef(version),
  reusable: false,
  uiCallsAt: uiVersion === null ? null : `v${uiVersion}`,
});

/* ---------- commands on a credentialed job ---------- */


/** A run script as an allowlist holds it: trailing spaces on each line
 *  and line breaks at the end dropped. */
export const normalizeRun = (script: string) => script.split("\n").map((line) => line.replace(/[ \t]+$/, "")).join("\n").replace(/\n+$/, "");

/** Problems with a run script on a job that can hold AWS credentials: the
 *  command-by-command reading's, and a refusal of anything not in the
 *  allowlist. */
export function checkCredentialedRun(script: string, allowed: readonly string[]): string[] {
  if (allowed.includes(normalizeRun(script))) return [];
  const problems = checkCredentialedScript(script);
  return problems.length ? problems : [`"${script.trim().split("\n")[0]}" is not one of the scripts a job that can hold AWS credentials may run (its allowlist)`];
}

const NPM_INSTALLS = new Set(["ci", "install", "i", "in", "ins", "inst", "insta", "instal", "isnt", "isntal", "isntall", "add", "update", "up", "upgrade", "udpate", "rebuild", "rb", "install-test", "it", "install-ci-test", "cit"]);
const NPM_OWN_SCRIPTS = new Set(["run", "run-script", "rum", "urn", "test", "t", "tst"]);
const NPM_EXEC = new Set(["exec", "x"]);
const PACKAGE_MANAGERS = new Set(["npm", "npx", "yarn", "pnpm", "pnpx", "bun", "bunx", "corepack"]);
const WRAPPERS = new Set([
  "sudo", "doas", "su", "env", "eval", "exec", "xargs", "command", "builtin", "nohup", "nice", "timeout", "time", "stdbuf",
  "script", "source", ".", "bash", "sh", "dash", "zsh", "ksh", "fish", "pwsh", "python", "python3", "perl", "ruby",
]);
/** Words a command may start with before its program. */
const SHELL_KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "(", "[[", "["]);

const stripWord = (w: string) => w.replace(/^[$(`{"']+/, "").replace(/["'`)}]+$/, "");

/** Problems with one shell command on a job that can hold AWS credentials.
 *  `command` is one command: no newline, ;, &&, || or |. */
export function checkCredentialedCommand(command: string): string | null {
  const text = command.trim();
  const words = text.split(/\s+/).filter(Boolean);
  let i = 0;
  while (i < words.length && SHELL_KEYWORDS.has(words[i]!)) i += 1;
  const assignments: string[] = [];
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!)) assignments.push(words[i++]!);
  const tool = stripWord(words[i] ?? "");
  const args = words.slice(i + 1);
  const later = args.map(stripWord).find((w) => PACKAGE_MANAGERS.has(w));
  if (later) return `"${text}" runs ${later} other than as the command itself; start the command with ${later}`;
  if (WRAPPERS.has(tool)) return `"${text}" runs through ${tool}, which this check cannot see into`;
  if (!PACKAGE_MANAGERS.has(tool)) return null;
  if (assignments.length) return `"${text}" sets ${assignments.map((a) => a.split("=")[0]).join(", ")} for ${tool}; the check cannot tell what that changes`;
  if (tool !== "npm" && tool !== "npx") return `"${text}" uses ${tool}; only npm and npx are allowed on a job that can hold AWS credentials`;
  const valued = args.find((a) => /^--(ignore-scripts|no-install|no)=/.test(a));
  if (valued) return `"${text}" gives ${valued.split("=")[0]} a value; write the bare flag`;
  if (tool === "npx") {
    return args[0] === "--no-install" || args[0] === "--no" ? null : `"${text}" may install a package and run its scripts; use npx --no-install as the first option`;
  }
  const sub = args[0] ?? "";
  if (sub.startsWith("-") || sub === "") return `"${text}" puts an option before npm's command, or has none; write npm <command> first`;
  if (NPM_INSTALLS.has(sub)) return args.includes("--ignore-scripts") ? null : `"${text}" runs install scripts; add --ignore-scripts`;
  if (NPM_OWN_SCRIPTS.has(sub)) return null;
  if (NPM_EXEC.has(sub)) return args.includes("--no-install") || args.includes("--no") ? null : `"${text}" may install a package; use --no-install`;
  return `"${text}": npm ${sub} is not a command this check knows`;
}

/** Problems with a whole run script on a job that can hold AWS credentials. */
export function checkCredentialedScript(script: string): string[] {
  const out: string[] = [];
  for (const line of script.split("\n")) {
    if (/\\\s*$/.test(line)) out.push(`"${line.trim()}" continues on the next line with \\; write each command on one line`);
  }
  // Command substitutions and subshells are split out as commands of their own.
  const commands = script
    .replace(/\$\(|`|\(|\)/g, "\n")
    .split(/\n|&&|\|\||;|\||&/)
    .map((c) => c.trim())
    .filter((c) => c && !c.startsWith("#"));
  for (const command of commands) {
    const problem = checkCredentialedCommand(command);
    if (problem) out.push(problem);
  }
  return out;
}

/* ---------- reading the YAML ---------- */

const isEmptyCollection = (n: Node) => (isMap(n) || isSeq(n)) && n.items.length === 0;

function keyOf(pair: Pair): string | null {
  return isScalar(pair.key) && typeof pair.key.value === "string" ? pair.key.value : null;
}

function get(map: YAMLMap, key: string): Node | undefined {
  const pair = map.items.find((p) => keyOf(p) === key);
  return pair?.value as Node | undefined;
}

const scalarText = (n: Node | undefined | null): string | null => (n && isScalar(n) && typeof n.value === "string" ? n.value : null);

/* ---------- calls to the kit's reusable workflows ---------- */

/** A file that calls one of the kit's workflows, as docs/CLIENT_REPO_SETUP.md
 *  shows it. Only its name is free. */
interface CallerForm {
  /** The called workflow's path, without its tag. */
  workflow: string;
  /** The calling job's name: for CI, part of the name of the check a
   *  ruleset requires. */
  job: string;
  /** The triggers (on) it may have, each with the inputs the job must then
   *  pass, exactly; COMMAND_INPUTS may be added. */
  shapes: readonly { on: unknown; inputs: Record<string, string> }[];
  /** The file's other top-level values, exactly. */
  top: Record<string, unknown>;
  /** Top-level values it may leave out, each with the values it may
   *  have. */
  optional: Record<string, readonly unknown[]>;
  /** The job's values besides uses and with, exactly. */
  body: Record<string, unknown>;
}

/** The inputs a caller of the kit's workflows may add: the commands the
 *  uncredentialed job runs for the type check and the tests. Literal text,
 *  never an expression: the called workflow runs it with bash -c. */
export const COMMAND_INPUTS: readonly string[] = ["typecheck-command", "test-command"];

/** The push branches of a caller on main only, and of one that also runs
 *  on the release channels' preview branches (src/channels.ts). */
const MAIN_ONLY = [MAIN_BRANCH];
const WITH_PREVIEW = [MAIN_BRANCH, PREVIEW_BRANCH_FILTER];
/** The push branches of a Dev caller: every branch but main, the preview
 *  branches, the merge queue's and the dependency bots', in this order. */
export const DEV_BRANCHES: readonly string[] = ["**", `!${MAIN_BRANCH}`, `!${PREVIEW_BRANCH_FILTER}`, "!gh-readonly-queue/**", "!dependabot/**", "!renovate/**"];

/** The publish caller's inputs, and the one a caller on preview branches adds. */
const PUBLISH_INPUTS = { "role-arn": "${{ vars.DEFINITION_PUBLISH_ROLE_ARN }}", "aws-region": "${{ vars.DEFINITION_AWS_REGION }}", bucket: "${{ vars.DEFINITION_BUCKET }}" };
export const PREVIEW_ROLE_INPUT = "preview-role-arn";
const PREVIEW_PUBLISH_INPUTS = { ...PUBLISH_INPUTS, [PREVIEW_ROLE_INPUT]: `\${{ vars.${PREVIEW_ROLE_VARIABLE} }}` };
/** The Dev caller's inputs. */
const DEV_PUBLISH_INPUTS = { "dev-role-arn": `\${{ vars.${DEV_ROLE_VARIABLE} }}`, "aws-region": PUBLISH_INPUTS["aws-region"], bucket: PUBLISH_INPUTS.bucket };

const CALLERS: readonly CallerForm[] = [
  {
    workflow: CLIENT_CI_WORKFLOW,
    job: "ci",
    // No filters: a pull request the check skips would merge unchecked, or
    // wait for a required check that never runs. A repository with release
    // channels also checks every push to a preview branch.
    shapes: [
      { on: { pull_request: null, push: { branches: MAIN_ONLY } }, inputs: {} },
      { on: { pull_request: null, push: { branches: WITH_PREVIEW } }, inputs: {} },
    ],
    top: { permissions: {} },
    // ci- is the original group; pdf- is for a repository whose screens'
    // CI caller has ci- (the two would cancel each other).
    optional: {
      concurrency: [
        { group: "ci-${{ github.ref }}", "cancel-in-progress": true },
        { group: "pdf-ci-${{ github.ref }}", "cancel-in-progress": true },
      ],
    },
    body: { permissions: { contents: "read" } },
  },
  {
    workflow: PUBLISH_WORKFLOW,
    job: "release",
    // No path filter, which could leave a branch's head unpublished, and no
    // concurrency, which the called workflow has. The called workflow picks
    // the environment and the role from the branch the run is on; a caller
    // that runs on preview branches passes the preview role too.
    shapes: [
      { on: { push: { branches: MAIN_ONLY }, workflow_dispatch: null }, inputs: PUBLISH_INPUTS },
      { on: { push: { branches: WITH_PREVIEW }, workflow_dispatch: null }, inputs: PREVIEW_PUBLISH_INPUTS },
      { on: { push: { branches: WITH_PREVIEW } }, inputs: PREVIEW_PUBLISH_INPUTS },
    ],
    top: { permissions: {} },
    optional: {},
    body: {
      if: "vars.DEFINITION_PUBLISH_ENABLED == 'true'",
      permissions: { contents: "read", "id-token": "write" },
    },
  },
  {
    workflow: DEV_PUBLISH_WORKFLOW,
    job: "dev-release",
    // Every push to every other branch, with no path filter, so that every
    // product has a release for every branch head; and no concurrency,
    // which the called workflow has per job.
    shapes: [
      { on: { push: { branches: DEV_BRANCHES }, workflow_dispatch: null }, inputs: DEV_PUBLISH_INPUTS },
      { on: { push: { branches: DEV_BRANCHES } }, inputs: DEV_PUBLISH_INPUTS },
    ],
    top: { permissions: {} },
    optional: {},
    body: {
      // The Dev caller's condition also keeps a manual run on main or a
      // preview branch from starting (the called workflow refuses them too).
      if: "vars.DEFINITION_PUBLISH_ENABLED == 'true' && github.ref != 'refs/heads/main' && !startsWith(github.ref, 'refs/heads/preview/')",
      permissions: { contents: "read", "id-token": "write" },
    },
  },
];

/** JSON text with sorted keys: equal for equal values whatever their order. */
const sortedText = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) => (isObject(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

/** Problems with a job that calls a reusable workflow, and with its file: it
 *  must be one of the kit's two, called exactly as CALLERS has it. */
function callerProblems(doc: Document, root: YAMLMap, jobName: string, job: YAMLMap, ref: string): { at: Node; message: string }[] {
  const out: { at: Node; message: string }[] = [];
  const uses = get(job, "uses")!;
  const target = scalarText(uses) ?? "";
  const form = CALLERS.find((c) => target.startsWith(`${c.workflow}@`));
  if (!form) return [{ at: uses, message: `job ${jobName} calls ${target ? JSON.stringify(target) : "a reusable workflow"}; ${ALLOWED_CALLS}, because this check cannot see what another one runs` }];
  const name = form.workflow.slice(form.workflow.lastIndexOf("/") + 1);
  if (target !== `${form.workflow}@${ref}`) out.push({ at: uses, message: `job ${jobName} calls ${name} at ${JSON.stringify(target.slice(form.workflow.length + 1))}, but the installed kit is ${ref}; run npx --no-install illustrations sync` });

  /** A mapping's keys and values against the form's. `free` keys are
   *  checked elsewhere, or may be anything. */
  const compare = (map: YAMLMap, where: string, exact: Record<string, unknown>, optional: Record<string, readonly unknown[]>, free: readonly string[]) => {
    for (const p of map.items) {
      const key = keyOf(p)!;
      if (!free.includes(key) && !Object.hasOwn(exact, key) && !Object.hasOwn(optional, key)) out.push({ at: p.key as Node, message: `${where} may not have "${key}"` });
    }
    const valueOf = (pair: Pair | undefined): unknown => (pair ? ((pair.value as Node | null)?.toJS(doc) ?? null) : undefined);
    for (const [key, value] of Object.entries(exact)) {
      const pair = map.items.find((p) => keyOf(p) === key);
      if (sortedText(valueOf(pair)) !== sortedText(value)) out.push({ at: (pair?.key as Node | undefined) ?? uses, message: `${where} must have ${key} exactly ${JSON.stringify(value)}` });
    }
    for (const [key, values] of Object.entries(optional)) {
      const pair = map.items.find((p) => keyOf(p) === key);
      if (!pair || Object.hasOwn(exact, key)) continue;
      if (!values.some((v) => sortedText(valueOf(pair)) === sortedText(v))) out.push({ at: pair.key as Node, message: `${where} must have ${key} exactly ${values.map((v) => JSON.stringify(v)).join(" or ")}, or none` });
    }
  };
  compare(root, `a workflow that calls ${name}`, form.top, form.optional, ["name", "jobs", "on"]);
  // The triggers decide which inputs the job must pass. Triggers that fit
  // no shape are reported, and the inputs read against the shape the job's
  // own inputs point to (with or without preview-role-arn).
  const onPair = root.items.find((p) => keyOf(p) === "on");
  const on: unknown = onPair ? ((onPair.value as Node | null)?.toJS(doc) ?? null) : undefined;
  let shape = form.shapes.find((s) => sortedText(s.on) === sortedText(on));
  if (!shape) {
    out.push({ at: (onPair?.key as Node | undefined) ?? uses, message: `a workflow that calls ${name} must have on exactly ${form.shapes.map((s) => JSON.stringify(s.on)).join(" or ")}` });
    const withNode = get(job, "with");
    const preview = withNode !== undefined && isMap(withNode) && get(withNode, PREVIEW_ROLE_INPUT) !== undefined;
    shape = form.shapes.find((s) => Object.hasOwn(s.inputs, PREVIEW_ROLE_INPUT) === preview) ?? form.shapes[0]!;
  }
  // "secrets" has its own message.
  compare(job, `the job that calls ${name}`, form.body, {}, ["uses", "secrets", "with"]);
  out.push(...inputProblems(doc, job, `the job that calls ${name}`, shape.inputs, uses));
  const jobs = (get(root, "jobs") as YAMLMap).items.map(keyOf);
  if (jobs.length !== 1 || jobName !== form.job) out.push({ at: uses, message: `a workflow that calls ${name} must have one job, named ${form.job} (it has ${jobs.join(", ")}); put other jobs in a workflow of their own` });
  return out;
}

/** Problems with the inputs (with) of a job that calls one of the kit's
 *  workflows: exactly `exact`, plus any of COMMAND_INPUTS as literal text. */
function inputProblems(doc: Document, job: YAMLMap, where: string, exact: Record<string, string>, uses: Node): { at: Node; message: string }[] {
  const out: { at: Node; message: string }[] = [];
  const withPair = job.items.find((p) => keyOf(p) === "with");
  const allowed = `its with may hold only ${[...Object.keys(exact), ...COMMAND_INPUTS].join(", ")}`;
  const exactly = () => `${where} must have with exactly ${JSON.stringify(exact)}${COMMAND_INPUTS.length ? `, and may add ${COMMAND_INPUTS.join(" and ")}` : ""}`;
  if (!withPair) return Object.keys(exact).length ? [{ at: uses, message: exactly() }] : [];
  const map = withPair.value as Node | null;
  if (!map || !isMap(map)) return [{ at: withPair.key as Node, message: `${where}: with must be a mapping; ${allowed}` }];
  let wrong = false;
  for (const p of map.items) {
    const key = keyOf(p)!;
    const value = p.value as Node | null;
    if (Object.hasOwn(exact, key)) {
      const given = value?.toJS(doc) ?? null;
      if (given !== exact[key]) wrong = true;
      // The mirror of the UI publish call's guard: the kit's publish job is
      // never handed the screens' publishing settings (ILLUSTRATA_*).
      const variable = typeof given === "string" ? UI_INPUT_VARIABLE.exec(given)?.[1] : undefined;
      if (variable !== undefined && /^ILLUSTRATA_/i.test(variable)) out.push({ at: p.key as Node, message: `${where} has ${key} from vars.${variable}, one of the screens' publishing settings (ILLUSTRATA_*); the kit publishes with its own (DEFINITION_*)` });
    } else if (key === PREVIEW_ROLE_INPUT) {
      out.push({ at: p.key as Node, message: `${where} may pass ${PREVIEW_ROLE_INPUT} only when its file also runs on a push to ${PREVIEW_BRANCH_FILTER} (on: push: branches: - main - ${PREVIEW_BRANCH_FILTER})` });
    } else if (COMMAND_INPUTS.includes(key)) {
      const text = scalarText(value);
      if (text === null) out.push({ at: p.key as Node, message: `${where}: ${key} must be text, the command to run` });
      else if (text.includes("${{")) out.push({ at: p.key as Node, message: `${where}: ${key} must be the command itself, without \${{ }} expressions` });
    } else out.push({ at: p.key as Node, message: `${where} may not have with "${key}"; ${allowed}` });
  }
  if (wrong || Object.keys(exact).some((k) => !map.items.some((p) => keyOf(p) === k))) out.push({ at: withPair.key as Node, message: exactly() });
  return out;
}

/** Problems with a job that calls one of the UI toolkit's workflows: its
 *  ref, its keys, whether it may hold credentials, and that a publish call
 *  is not handed a DEFINITION_* variable. Its other inputs are not read.
 *  Its permissions are checked with every job's (checkWorkflow), and a
 *  publish call's triggers with its file (uiPublishTriggerProblems). */
function uiCallerProblems(doc: Document, jobName: string, job: YAMLMap, ref: string | null): { at: Node; message: string }[] {
  const out: { at: Node; message: string }[] = [];
  const uses = get(job, "uses")!;
  const target = scalarText(uses) ?? "";
  const form = UI_WORKFLOWS.find((w) => target.startsWith(`${w.workflow}@`));
  if (!form) {
    const screenshots = target.startsWith(`${UI_WORKFLOW_PREFIX}pr-screenshots.yml@`) ? "; the UI toolkit's client-ci.yml takes the screenshots, so call that instead" : "";
    return [{ at: uses, message: `job ${jobName} calls ${JSON.stringify(target)}; ${ALLOWED_CALLS}, because this check cannot see what another one runs${screenshots}` }];
  }
  const name = `the UI toolkit's ${form.workflow.slice(UI_WORKFLOW_PREFIX.length)}`;
  const at = target.slice(form.workflow.length + 1);
  if (ref === null) out.push({ at: uses, message: `job ${jobName} calls ${name}, but package.json does not list ${UI_TOOLKIT_NAME} at an exact version; install it (npm install --save-dev --save-exact ${UI_TOOLKIT_NAME}@<version>) so the call's tag can be checked` });
  else if (at !== ref) out.push({ at: uses, message: `job ${jobName} calls ${name} at ${JSON.stringify(at)}, but the installed UI toolkit is ${ref}; call it at @${ref} (the UI toolkit's sync keeps the tags in step)` });
  for (const p of job.items) {
    const key = keyOf(p)!;
    if (key !== "secrets" && !UI_CALLER_KEYS.has(key)) out.push({ at: p.key as Node, message: `the job that calls ${name} may not have "${key}"` });
  }
  const permissions = get(job, "permissions");
  if (!form.credentials && permissions !== undefined && isMap(permissions) && scalarText(get(permissions, "id-token")) === "write") {
    out.push({ at: permissions, message: `job ${jobName} calls ${name}, which holds no cloud credentials; it may not have id-token: write` });
  }
  // A guard against a mistake, not a boundary (the role's trust is): a UI
  // publish job is never handed the PDF side's publishing role, bucket or
  // switch (the DEFINITION_* variables). So each input is literal text or
  // exactly one repository variable by name, which can be read here, and
  // nothing in strategy names one.
  if (form.credentials) {
    const withNode = get(job, "with");
    if (withNode && isMap(withNode)) {
      for (const p of withNode.items) {
        const value = (p.value as Node | null)?.toJS(doc) ?? null;
        const variable = typeof value === "string" ? UI_INPUT_VARIABLE.exec(value)?.[1] : undefined;
        const literal = value === null || typeof value === "number" || typeof value === "boolean" || (typeof value === "string" && !value.includes("${{"));
        if (variable !== undefined && /^DEFINITION_/i.test(variable)) out.push({ at: p.key as Node, message: `job ${jobName} calls ${name} with ${keyOf(p)} from vars.${variable}, one of the PDF products' publishing settings (DEFINITION_*); the UI toolkit publishes with its own (ILLUSTRATA_*)` });
        else if (variable === undefined && !literal) out.push({ at: p.key as Node, message: `job ${jobName} calls ${name} with ${keyOf(p)} that is neither literal text nor exactly \${{ vars.<NAME> }}; write each input as one or the other, so the check can see it is not a DEFINITION_* variable` });
      }
    }
    const strategy = get(job, "strategy");
    if (strategy && /DEFINITION_/i.test(JSON.stringify(strategy.toJS(doc) ?? null))) out.push({ at: strategy, message: `job ${jobName} calls ${name} with a strategy that names a DEFINITION_* variable, one of the PDF products' publishing settings` });
  }
  return out;
}

/** An input that is exactly one repository variable: ${{ vars.NAME }}. */
const UI_INPUT_VARIABLE = /^\$\{\{\s*vars\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/;

/** The triggers a file with a UI toolkit publish call may have, as the
 *  kit's own publish caller: a push to main, or to main and the release
 *  channels' preview branches, and optionally a manual run (whose branch
 *  the environments' rules limit). */
const UI_PUBLISH_TRIGGERS = [{ push: { branches: MAIN_ONLY } }, { push: { branches: WITH_PREVIEW } }, { push: { branches: DEV_BRANCHES } }];

function uiPublishTriggerProblems(doc: Document, root: YAMLMap, uses: Node): { at: Node; message: string }[] {
  const on = get(root, "on");
  const found: unknown = on?.toJS(doc) ?? null;
  const rest = isObject(found) ? Object.fromEntries(Object.entries(found).filter(([k, v]) => !(k === "workflow_dispatch" && v === null))) : found;
  if (UI_PUBLISH_TRIGGERS.some((t) => sortedText(rest) === sortedText(t))) return [];
  return [{ at: on ?? uses, message: `a workflow that calls the UI toolkit's publish-release.yml must run only on a push to main (on: push: branches: - main), or to main and ${PREVIEW_BRANCH_FILTER} (branches: - main - ${PREVIEW_BRANCH_FILTER}), or to the Dev branches (branches: ${DEV_BRANCHES.map((b) => `- '${b}'`).join(" ")}), and may add workflow_dispatch; nothing else` }];
}

/* ---------- the check ---------- */

export function checkWorkflow(file: string, source: string, rules: WorkflowRules): WorkflowProblem[] {
  const problems: WorkflowProblem[] = [];
  const counter = new LineCounter();
  const lineOf = (n: { range?: [number, number, number] | null } | null | undefined) => (n?.range ? counter.linePos(n.range[0]).line : 0);
  const add = (at: number | { range?: [number, number, number] | null } | null | undefined, message: string) =>
    problems.push({ file, line: typeof at === "number" ? at : lineOf(at), message });

  const docs = parseAllDocuments(source, { uniqueKeys: true, lineCounter: counter, prettyErrors: false, strict: true }) as Document.Parsed[] | { errors: unknown[] };
  if (!Array.isArray(docs) || docs.length !== 1) return [{ file, line: 0, message: "must hold exactly one YAML document" }];
  const doc = docs[0]!;
  const sourceLines = source.split(/\r?\n/);
  for (const e of [...doc.errors, ...doc.warnings]) {
    const line = counter.linePos(e.pos[0]).line;
    if (e.code === "DUPLICATE_KEY") {
      const key = /^\s*(?:-\s+)*(["']?)([^"':]+)\1\s*:/.exec(sourceLines[line - 1] ?? "")?.[2] ?? "a key";
      add(line, `"${key}" appears twice in one mapping`);
    } else {
      add(line, `does not parse as YAML GitHub reads the same way: ${e.message.split("\n")[0]}`);
    }
  }
  if (problems.length) return problems;

  // Structure-hiding YAML, anywhere in the file.
  const anchorsAndTags = (n: Node) => {
    if (n.anchor) add(n, `uses an anchor (&${n.anchor}); write the value out`);
    if (n.tag) add(n, `uses an explicit tag (${n.tag})`);
  };
  const collection = (n: Node) => {
    anchorsAndTags(n);
    if ((isMap(n) || isSeq(n)) && n.flow && n.items.length > 0) add(n, "uses a flow collection ({ ... } or [ ... ]); write it in block style");
  };
  visit(doc, {
    Alias(_k, n) {
      add(n, "uses an alias (*name); write the value out");
    },
    Map(_k, n) {
      collection(n);
    },
    Seq(_k, n) {
      collection(n);
    },
    Pair(_k, p) {
      if (!isScalar(p.key) || typeof p.key.value !== "string") add(p.key as Node, "has a key that is not plain text");
      else if (p.key.value === "<<") add(p.key as Node, "uses a merge key (<<); write the values out");
      // An if is an expression without ${{ }} too.
      else if (p.key.value === "if" && /\bsecrets\b/i.test(scalarText(p.value as Node) ?? "")) add(p.key as Node, "reads a secret; these workflows take no secrets");
    },
    Scalar(_k, n) {
      anchorsAndTags(n);
      // The word anywhere after an expression starts, in any letter case: a
      // brace in a text inside the expression (format('{0}', ...)) does not
      // end it.
      if (typeof n.value === "string" && /\$\{\{[^]*\bsecrets\b/i.test(n.value)) add(n, "reads a secret; these workflows take no secrets");
    },
  });
  if (problems.length) return problems.sort((a, b) => a.line - b.line);

  const root = doc.contents;
  if (!isMap(root)) return [{ file, line: 0, message: "the workflow must be a mapping" }];
  for (const pair of root.items) {
    const key = keyOf(pair)!;
    if (key === "defaults") add(pair.key as Node, "defaults is not allowed: it can change the shell every run step uses");
    else if (!TOP_KEYS.has(key)) add(pair.key as Node, `top-level key "${key}" is not one this check knows`);
  }

  // Triggers.
  const on = get(root, "on");
  const triggerNames: { name: string; node: Node }[] = [];
  if (!on) add(1, "has no on: triggers");
  else if (isScalar(on)) triggerNames.push({ name: String(on.value), node: on });
  else if (isSeq(on)) for (const item of on.items) triggerNames.push({ name: String(isScalar(item) ? item.value : ""), node: item as Node });
  else if (isMap(on)) for (const p of on.items) triggerNames.push({ name: keyOf(p) ?? "", node: p.key as Node });
  for (const t of triggerNames) {
    if (t.name === "pull_request_target") add(t.node, "pull_request_target is not allowed: it runs with the base repository's permissions on untrusted code");
    else if (!TRIGGERS.has(t.name) && !(rules.reusable && t.name === "workflow_call")) add(t.node, `trigger "${t.name}" is not one this check knows`);
  }
  const call = on && isMap(on) ? get(on, "workflow_call") : undefined;
  if (call && isMap(call) && get(call, "secrets") !== undefined) add(call, "takes secrets; these workflows take no secrets");

  // Permissions, at workflow level and on each job.
  const checkPermissions = (node: Node | undefined, where: string, atWorkflow: boolean) => {
    if (node === undefined) {
      if (atWorkflow) add(1, "has no workflow-level permissions; set permissions: {}");
      return;
    }
    if (isScalar(node)) {
      add(node, /write-all/.test(String(node.value)) ? "write-all is not allowed; grant each permission by name" : `${where} permissions must be a mapping, not "${String(node.value)}"`);
      return;
    }
    if (!isMap(node)) {
      add(node, `${where} permissions must be a mapping`);
      return;
    }
    for (const p of node.items) {
      const scope = keyOf(p) ?? "";
      const level = scalarText(p.value as Node);
      if (!PERMISSION_SCOPES.has(scope)) add(p.key as Node, `permission "${scope}" is not one this check knows`);
      if (level === null || !["read", "write", "none"].includes(level)) add(p.value as Node, `permission ${scope} must be read, write or none`);
      if (atWorkflow && scope === "id-token") add(p.key as Node, "id-token is granted at workflow level; grant it only on the job that assumes a role");
    }
  };
  checkPermissions(get(root, "permissions"), "workflow", true);

  const npmEnv = (env: Node | undefined) => {
    if (env && isMap(env)) for (const p of env.items) if (/^npm_config_/i.test(keyOf(p) ?? "")) add(p.key as Node, `${keyOf(p)} changes how npm behaves; it is not allowed`);
  };
  npmEnv(get(root, "env"));

  const jobs = get(root, "jobs");
  if (!jobs || !isMap(jobs)) {
    add(jobs ?? 1, "jobs must be a mapping");
    return problems.sort((a, b) => a.line - b.line);
  }
  /** A UI toolkit publish call in this file, whose triggers are checked
   *  once, after the jobs. */
  let uiPublishFile: Node | null = null;
  for (const jobPair of jobs.items) {
    const jobName = keyOf(jobPair) ?? "";
    const job = jobPair.value as Node;
    if (!isMap(job)) {
      add(jobPair.key as Node, `job ${jobName} must be a mapping`);
      continue;
    }
    if (rules.callsAt !== null && get(job, "uses") !== undefined) {
      const secrets = job.items.find((p) => keyOf(p) === "secrets");
      if (secrets) add(secrets.key as Node, "passes secrets; these workflows take no secrets");
      const target = scalarText(get(job, "uses")) ?? "";
      if (target.startsWith(UI_WORKFLOW_PREFIX)) {
        for (const p of uiCallerProblems(doc, jobName, job, rules.uiCallsAt ?? null)) add(p.at, p.message);
        checkPermissions(get(job, "permissions"), `job ${jobName}`, false);
        if (target.startsWith(`${UI_WORKFLOW_PREFIX}publish-release.yml@`)) uiPublishFile = get(job, "uses")!;
      } else {
        for (const p of callerProblems(doc, root, jobName, job, rules.callsAt)) add(p.at, p.message);
      }
      continue;
    }
    for (const p of job.items) {
      const key = keyOf(p)!;
      if (key === "secrets") add(p.key as Node, "passes secrets; these workflows take no secrets");
      else if (key === "uses") add(p.key as Node, `job ${jobName} calls a reusable workflow; this check cannot see what it runs`);
      else if (key === "container" || key === "services") add(p.key as Node, `job ${jobName} uses ${key} (Docker images); not allowed`);
      else if (key === "defaults") add(p.key as Node, "defaults is not allowed: it can change the shell every run step uses");
      else if (!JOB_KEYS.has(key)) add(p.key as Node, `job ${jobName}: key "${key}" is not one this check knows`);
    }
    const permissions = get(job, "permissions");
    checkPermissions(permissions, `job ${jobName}`, false);
    npmEnv(get(job, "env"));
    const stepEnvs: Node[] = [];
    const workingDirectories: Node[] = [];

    const steps = get(job, "steps");
    if (!steps || !isSeq(steps)) {
      add(job, `job ${jobName} must have a list of steps`);
      continue;
    }
    let credentialed = permissions !== undefined && isMap(permissions) && scalarText(get(permissions, "id-token")) === "write";
    const runs: { node: Node; script: string }[] = [];
    for (const step of steps.items) {
      if (!isMap(step)) {
        add(step as Node, `job ${jobName}: each step must be a mapping`);
        continue;
      }
      for (const p of step.items) {
        const key = keyOf(p)!;
        if (key === "secrets") add(p.key as Node, "passes secrets; these workflows take no secrets");
        else if (!STEP_KEYS.has(key)) add(p.key as Node, `job ${jobName}: step key "${key}" is not one this check knows`);
      }
      npmEnv(get(step, "env"));
      const stepEnv = get(step, "env");
      if (stepEnv) stepEnvs.push(stepEnv);
      const wd = get(step, "working-directory");
      if (wd) workingDirectories.push(wd);
      const uses = get(step, "uses");
      const run = get(step, "run");
      if ((uses === undefined) === (run === undefined)) add(step, `job ${jobName}: a step needs exactly one of uses and run`);
      const shell = get(step, "shell");
      if (shell !== undefined && scalarText(shell) !== "bash") add(shell, `job ${jobName}: shell must be bash`);
      if (uses !== undefined) {
        const target = scalarText(uses);
        if (target === null) add(uses, "uses must be text");
        else if (target.startsWith("./") || target.startsWith("../")) add(uses, `${target}: local actions are not allowed; this check cannot see what they run`);
        else if (target.startsWith("docker://")) add(uses, `${target}: Docker actions are not allowed`);
        else if (!PINNED_USES.test(target)) add(uses, `${target} is not pinned to a full commit SHA`);
        else if (!VERSION_COMMENT.test((uses.comment ?? "").trim())) add(uses, `${target} needs a "# vX.Y.Z" comment naming the pinned version`);
        if (target !== null && /^aws-actions\/configure-aws-credentials@/.test(target)) credentialed = true;
      }
      const withNode = get(step, "with");
      if (withNode && isMap(withNode) && get(withNode, "role-to-assume") !== undefined) credentialed = true;
      if (run !== undefined) {
        const script = scalarText(run);
        if (script === null) add(run, "run must be text");
        else {
          runs.push({ node: run, script });
          // Where the kit is not installed, npx would fetch another package of that name.
          if (/\bnpx\s+(?!--no-install\s)(?:-\S+\s+)*illustrations\b/.test(script)) add(run, `job ${jobName} could run another package called illustrations; use npx --no-install illustrations`);
        }
      }
    }
    if (!credentialed) continue;
    if (rules.credentialed === null) {
      add(jobPair.key as Node, `job ${jobName} can hold cloud credentials (id-token: write, configure-aws-credentials or role-to-assume); only a job that calls the kit's publish-release.yml, or the UI toolkit's (@illustrata/client-sdk) publish-release.yml, may`);
      continue;
    }
    for (const { node, script } of runs) {
      for (const problem of checkCredentialedRun(script, rules.credentialed.runs)) add(node, `job ${jobName} can hold AWS credentials: ${problem}`);
    }
    const rootEnv = get(root, "env");
    const jobEnv = get(job, "env");
    for (const [env, where] of [[rootEnv, "the workflow"], [jobEnv, `job ${jobName}`]] as const) {
      if (env && !isEmptyCollection(env)) add(env, `job ${jobName} can hold AWS credentials: ${where} sets environment variables; set them on the step that needs them`);
    }
    for (const env of stepEnvs) {
      if (!isMap(env)) add(env, `job ${jobName}: env must be a mapping`);
      else for (const p of env.items) {
        const name = keyOf(p) ?? "";
        if (!rules.credentialed.env.includes(name)) add(p.key as Node, `job ${jobName} can hold AWS credentials: environment variable ${name} is not one it may set (its allowlist)`);
      }
    }
    for (const wd of workingDirectories) add(wd, `job ${jobName} can hold AWS credentials: a step may not set working-directory; it changes which package.json npm reads`);
  }
  if (uiPublishFile !== null) for (const p of uiPublishTriggerProblems(doc, root, uiPublishFile)) add(p.at, p.message);
  return problems.sort((a, b) => a.line - b.line);
}

/** Checks a client repository's .github/workflows/: every file, and that
 *  exactly one job calls each of the kit's reusable workflows. Jobs may
 *  also call the UI toolkit's at the version the repository has. */
export function checkClientWorkflows(repoRoot: string, rules: WorkflowRules = clientRules(undefined, uiToolkitVersion(repoRoot))): WorkflowProblem[] {
  const folder = ".github/workflows";
  const dir = join(repoRoot, ".github", "workflows");
  const names = existsSync(dir) ? readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort() : [];
  if (names.length === 0) return [{ file: folder, line: 0, message: "no workflow files found" }];
  const files = names.map((name) => ({ file: `${folder}/${name}`, source: readFileSync(join(dir, name), "utf8") }));
  const problems = files.flatMap(({ file, source }) => checkWorkflow(file, source, rules));
  for (const workflow of [CLIENT_CI_WORKFLOW, PUBLISH_WORKFLOW, DEV_PUBLISH_WORKFLOW]) {
    const calls = files.flatMap(({ source }) => jobCalls(source)).filter((target) => target.startsWith(`${workflow}@`)).length;
    const name = workflow.slice(workflow.lastIndexOf("/") + 1);
    // publish-dev.yml is optional: at most one job calls it.
    if (workflow === DEV_PUBLISH_WORKFLOW) {
      if (calls > 1) problems.push({ file: folder, line: 0, message: `${calls} jobs call the kit's ${name}; at most one may (the kit's docs/CLIENT_REPO_SETUP.md)` });
      continue;
    }
    if (calls !== 1) problems.push({ file: folder, line: 0, message: `${calls === 0 ? "no job calls" : `${calls} jobs call`} the kit's ${name}; exactly one must (the kit's docs/CLIENT_REPO_SETUP.md)` });
  }
  return problems;
}

/** True when a job calls the kit's publish-dev.yml, so the repository
 *  needs the Dev environment and role variable. */
export function publishCallerDev(repoRoot: string): boolean {
  const dir = join(repoRoot, ".github", "workflows");
  const names = existsSync(dir) ? readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)) : [];
  return names.some((name) => jobCalls(readFileSync(join(dir, name), "utf8")).some((target) => target.startsWith(`${DEV_PUBLISH_WORKFLOW}@`)));
}

/** True when the job that calls the kit's publish-release.yml is in a file
 *  that runs on pushes to preview branches (release channels), so the
 *  repository needs the preview environment and role variable. */
export function publishCallerPreview(repoRoot: string): boolean {
  const dir = join(repoRoot, ".github", "workflows");
  const names = existsSync(dir) ? readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)) : [];
  return names.some((name) => {
    const source = readFileSync(join(dir, name), "utf8");
    if (!jobCalls(source).some((target) => target.startsWith(`${PUBLISH_WORKFLOW}@`))) return false;
    const docs = parseAllDocuments(source);
    const root = Array.isArray(docs) ? docs[0]?.toJS() : null;
    const branches: unknown = isObject(root) && isObject(root.on) && isObject(root.on.push) ? root.on.push.branches : undefined;
    return Array.isArray(branches) && branches.includes(PREVIEW_BRANCH_FILTER);
  });
}

/** The reusable workflows a file's jobs call; none for a file that does not
 *  parse (checkWorkflow reports that). */
function jobCalls(source: string): string[] {
  const docs = parseAllDocuments(source);
  const root = Array.isArray(docs) ? docs[0]?.contents : null;
  const jobs = root && isMap(root) ? get(root, "jobs") : undefined;
  if (!jobs || !isMap(jobs)) return [];
  return jobs.items.flatMap((p) => (isMap(p.value) ? [scalarText(get(p.value, "uses")) ?? ""] : []));
}
