/* The repository commands: sync (src/sync.ts), copy-typst, template-guard
   and doctor (src/doctor.ts), on a complete made-up client repository. The
   online checks run against canned answers; nothing here asks GitHub or
   npm. Needs Typst 0.15.1. */

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { copyReviewTyp, reviewTypState } from "../src/copy-typst.ts";
import { commandChannel } from "../src/channels.ts";
import { doctorChecks, githubRepositoryOf, olderVersion, onlineChecks, PUBLISH_VARIABLES, type Run } from "../src/doctor.ts";
import { CLIENT_CI_WORKFLOW, KIT_NAME, KIT_VERSION, PUBLISH_WORKFLOW } from "../src/package.ts";
import { SHARED_END, SHARED_START, syncRepository } from "../src/sync.ts";
import { isTemplate, templateGuardProblems } from "../src/template-guard.ts";
import { illustrations, kitRoot, projectCopy, SOURCE_REPOSITORY } from "./helpers.ts";
import { runsRoot, sampleKey, sampleRoot } from "./sample-product.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A client repository that passes every check. */
function clientRepository(version = KIT_VERSION): string {
  const root = projectCopy(sampleRoot);
  dirs.push(root);
  const write = (path: string, text: string) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  write("package.json", JSON.stringify({ type: "module", illustrata: { sourceRepository: SOURCE_REPOSITORY }, scripts: { typecheck: "tsc", test: "vitest run" }, devDependencies: { [KIT_NAME]: KIT_VERSION } }));
  write("package-lock.json", "{}");
  write(".nvmrc", "22\n");
  write(".gitignore", "node_modules/\ndist/\n.env\n.env.*\n");
  cpSync(join(kitRoot, ".gitattributes"), join(root, ".gitattributes"));
  write("AGENTS.md", "# Client rules\n\nKeep $& and $1 as they are.\n");
  write("products/sample-document/tests/design.test.ts", 'await designCaseSuite(repoRoot, "sample-document", { print: [] });\n');
  write(".github/workflows/ci.yml", `on:\n  pull_request:\n  push:\n    branches:\n      - main\npermissions: {}\njobs:\n  ci:\n    uses: ${CLIENT_CI_WORKFLOW}@v${version}\n    permissions:\n      contents: read\n`);
  write(
    ".github/workflows/release.yml",
    `# The kit's workflow.\non:\n  push:\n    branches:\n      - main\n  workflow_dispatch:\npermissions: {}\njobs:\n  release:\n    if: vars.DEFINITION_PUBLISH_ENABLED == 'true'\n    uses: ${PUBLISH_WORKFLOW}@v${version}\n    permissions:\n      contents: read\n      id-token: write\n    with:\n      role-arn: \${{ vars.DEFINITION_PUBLISH_ROLE_ARN }}\n      aws-region: \${{ vars.DEFINITION_AWS_REGION }}\n      bucket: \${{ vars.DEFINITION_BUCKET }}\n`,
  );
  syncRepository(root, true);
  return root;
}

const missing = async (root: string, template = false) => (await doctorChecks(root, { template })).filter((r) => r.status === "missing").map((r) => r.message);
const edit = (root: string, path: string, change: (text: string) => string) => writeFileSync(join(root, path), change(readFileSync(join(root, path), "utf8")));
const editPackage = (root: string, change: (pkg: any) => void) =>
  edit(root, "package.json", (text) => {
    const pkg = JSON.parse(text);
    change(pkg);
    return JSON.stringify(pkg);
  });

describe("sync", () => {
  it("--strict finds another tag and a missing or changed shared section, and changes nothing", () => {
    const root = clientRepository();
    expect(syncRepository(root, false)).toStrictEqual({ problems: [], changes: [] });
    edit(root, ".github/workflows/ci.yml", (t) => t.replace(`@v${KIT_VERSION}`, "@v0.0.1"));
    edit(root, "AGENTS.md", (t) => t.replace(SHARED_END, `An edit.\n${SHARED_END}`));
    const before = readFileSync(join(root, "AGENTS.md"), "utf8");
    expect(syncRepository(root, false)).toStrictEqual({
      problems: [`.github/workflows/ci.yml: client-ci.yml is at @v0.0.1, the installed kit is ${KIT_VERSION} (@v${KIT_VERSION})`, `AGENTS.md's shared section is not the one of kit ${KIT_VERSION}`],
      changes: [],
    });
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toBe(before);
    expect(illustrations(root, ["sync", "--strict"]).status).toBe(1);
  });

  it("rewrites both, keeps everything else, and then has nothing to do", () => {
    const root = clientRepository("0.0.1");
    const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
    expect(agents.startsWith("# Client rules\n\nKeep $& and $1 as they are.\n\n<!-- illustrations-kit:shared:start -->\n")).toBe(true);
    expect(agents).toContain(readFileSync(join(kitRoot, "docs", "AGENTS_SHARED.md"), "utf8").trim());
    expect(readFileSync(join(root, ".github/workflows/release.yml"), "utf8")).toContain(`# The kit's workflow.\non:`);
    expect(readFileSync(join(root, ".github/workflows/release.yml"), "utf8")).toContain(`${PUBLISH_WORKFLOW}@v${KIT_VERSION}\n`);
    edit(root, "AGENTS.md", (t) => `${t.replace(SHARED_END, `An edit.\n${SHARED_END}`)}\nAfter.\n`);
    expect(illustrations(root, ["sync"]).stdout).toMatch(/AGENTS\.md: updated the kit's shared section\nIn step with/);
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toBe(`${agents}\nAfter.\n`);
    expect(syncRepository(root, true)).toStrictEqual({ problems: [], changes: [] });
  });

  it("refuses an AGENTS.md that is missing, or whose markers are not a pair", () => {
    const root = clientRepository();
    edit(root, "AGENTS.md", (t) => t.replace(SHARED_END, ""));
    expect(syncRepository(root, true).problems).toStrictEqual([`AGENTS.md must have ${SHARED_START} and ${SHARED_END} once each, in that order`]);
    rmSync(join(root, "AGENTS.md"));
    expect(syncRepository(root, true).problems[0]).toMatch(/^AGENTS\.md does not exist/);
  });
});

describe("copy-typst", () => {
  it("writes the installed kit's review.typ into the reviewed document, and says when it is there", async () => {
    const root = clientRepository();
    const lib = join(root, "products", sampleKey, "documents", "illustration", "lib", "review.typ");
    expect(await copyReviewTyp(root, sampleKey)).toMatch(/is already the kit's$/);
    writeFileSync(lib, "// older\n");
    expect(await missing(root)).toStrictEqual([`products/${sampleKey}/documents/illustration/lib/review.typ is not the installed kit's; run npx --no-install illustrations copy-typst ${sampleKey}`]);
    expect(illustrations(root, ["copy-typst"]).stdout).toBe(`products/${sampleKey}/documents/illustration/lib/review.typ replaced. The product's release ID changes.\n`);
    expect(readFileSync(lib).equals(readFileSync(join(kitRoot, "typst", "review.typ")))).toBe(true);
    rmSync(join(lib, ".."), { recursive: true });
    expect(reviewTypState(join(lib, "..", ".."))).toBe("missing");
    expect(await copyReviewTyp(root, sampleKey, "illustration")).toMatch(/ written\./);
  });
});

describe("template-guard", () => {
  it("fails while a product has the client key example, except in the template itself", () => {
    expect(templateGuardProblems([{ productKey: "a", clientKey: "example" }, { productKey: "b", clientKey: "acme" }])).toStrictEqual([
      'products/a still has the template\'s client key "example": run the template\'s set-up (npm run init)',
    ]);
    expect([isTemplate(["--template"], {}), isTemplate([], { ILLUSTRATA_IS_TEMPLATE: "true" }), isTemplate([], { ILLUSTRATA_IS_TEMPLATE: "false" })]).toStrictEqual([true, true, false]);
    const root = clientRepository();
    expect(illustrations(root, ["template-guard"]).status).toBe(0);
    edit(root, `products/${sampleKey}/version.ts`, (t) => t.replace('"sample-carrier"', '"example"'));
    expect(illustrations(root, ["template-guard"]).stderr).toMatch(/products\/sample-document still has the template's client key "example"/);
    expect(illustrations(root, ["template-guard", "--template"]).status).toBe(0);
    expect(illustrations(root, ["doctor"]).status).toBe(1);
    expect(illustrations(root, ["doctor", "--template"]).status).toBe(0);
  });
});

describe("doctor, offline", () => {
  it("passes a complete repository, from the command line too", async () => {
    const root = clientRepository();
    expect(await missing(root)).toStrictEqual([]);
    const { status, stdout } = illustrations(root, ["doctor"]);
    expect(status).toBe(0);
    expect(stdout).toMatch(/^OK\n/);
    expect(stdout).not.toMatch(/Missing/);
  });

  it.each<[string, (root: string) => void, RegExp]>([
    ["a range instead of an exact kit version", (r) => editPackage(r, (p) => (p.devDependencies[KIT_NAME] = "^0.1.0")), /at "\^0\.1\.0"; pin an exact version/],
    ["another kit version than the one installed", (r) => editPackage(r, (p) => (p.devDependencies[KIT_NAME] = "99.0.0")), /pins .* 99\.0\.0, but .* is installed; run npm ci/],
    ["no kit", (r) => editPackage(r, (p) => delete p.devDependencies), /does not list @illustrata\/illustrations-kit/],
    ["no module type", (r) => editPackage(r, (p) => delete p.type), /needs "type": "module"/],
    ["no typecheck script", (r) => editPackage(r, (p) => delete p.scripts.typecheck), /needs a "typecheck" script/],
    ["a malformed source repository", (r) => editPackage(r, (p) => (p.illustrata.sourceRepository = "x")), /package\.json needs "illustrata"/],
    ["no LF rule", (r) => edit(r, ".gitattributes", (t) => t.replace("* text=auto eol=lf\n", "")), /^\.gitattributes needs the line "\* text=auto eol=lf"/],
    [".env not ignored", (r) => edit(r, ".gitignore", (t) => t.replace(".env\n", "")), /^\.gitignore needs the line "\.env"/],
    ["no .nvmrc", (r) => rmSync(join(r, ".nvmrc")), /^\.nvmrc must name Node 22 or later/],
    ["no lockfile", (r) => rmSync(join(r, "package-lock.json")), /^package-lock\.json does not exist/],
    ["a workflow off its rules", (r) => edit(r, ".github/workflows/ci.yml", (t) => t.replace("contents: read", "contents: write")), /^\.github\/workflows\/ci\.yml:\d+: the job that calls client-ci\.yml must have permissions exactly \{"contents":"read"\}$/],
    ["a reviewed product without the design suite", (r) => rmSync(join(r, "products", sampleKey, "tests"), { recursive: true }), /has review\.ts, so its tests\/design\.test\.ts must call await designCaseSuite/],
    ["the design suite commented out", (r) => edit(r, `products/${sampleKey}/tests/design.test.ts`, (t) => `// ${t}`), /must call await designCaseSuite/],
    ["an invalid client key", (r) => edit(r, `products/${sampleKey}/version.ts`, (t) => t.replace('"sample-carrier"', '"Sample Carrier"')), /clientKey "Sample Carrier" must be lower-case words/],
    ["two clients' products", (r) => cpSync(join(runsRoot, "products"), join(r, "products"), { recursive: true }), /^The products have different client keys \(sample-carrier, sample-client\)/],
    ["a product that does not load", (r) => writeFileSync(join(r, "products", sampleKey, "product.ts"), "export default nothing;\n"), /^A product does not load: /],
    ["a product folder whose name is not a key", (r) => cpSync(join(r, "products", sampleKey), join(r, "products", "Sample_Two"), { recursive: true }), /^products\/Sample_Two has a product\.ts, but "Sample_Two" is not a product key .*, so every command skips it$/],
    ["no products", (r) => rmSync(join(r, "products"), { recursive: true }), /^There are no products/],
  ])("finds %s", async (_what, change, message) => {
    const root = clientRepository();
    change(root);
    const found = await missing(root);
    expect(found.some((m) => message.test(m)), found.join("\n")).toBe(true);
  });

  it("finds a Typst program that is missing or another version", async () => {
    const root = clientRepository();
    const typst = process.env.TYPST;
    try {
      process.env.TYPST = join(root, "no-typst");
      expect(await missing(root)).toStrictEqual(['Typst 0.15.1 is not installed (as "typst" on PATH, or named by the TYPST environment variable)']);
      const other = join(mkdtempSync(join(tmpdir(), "illustrations-typst-")), "typst");
      dirs.push(join(other, ".."));
      writeFileSync(other, "#!/bin/sh\necho 'typst 0.14.0 (x)'\n", { mode: 0o755 });
      process.env.TYPST = other;
      expect((await missing(root))[0]).toMatch(/is Typst 0\.14\.0; the products declare 0\.15\.1$/);
    } finally {
      if (typst === undefined) delete process.env.TYPST;
      else process.env.TYPST = typst;
    }
  });

  it("compares the source repository with the git remote, letter case included, when there is one", async () => {
    const root = clientRepository();
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
    git("init", "--quiet");
    expect(await missing(root)).toStrictEqual([]);
    git("remote", "add", "origin", `https://github.com/${SOURCE_REPOSITORY}.git`);
    expect(await missing(root)).toStrictEqual([]);
    git("remote", "set-url", "origin", "git@github.com:Sample-Org/sample-illustrations.git");
    expect((await missing(root))[0]).toMatch(/^package\.json's illustrata\.sourceRepository is sample-org\/sample-illustrations, but the git remote is Sample-Org\/sample-illustrations/);
    git("remote", "set-url", "origin", "https://git.example.com/a/b.git");
    expect(await missing(root)).toStrictEqual([]);
  });

  it("reads GitHub remotes in every usual form", () => {
    for (const url of ["https://github.com/o/r", "https://github.com/o/r.git", "https://x-access-token:abc@github.com/o/r.git", "git@github.com:o/r.git", "ssh://git@github.com/o/r.git"]) expect(githubRepositoryOf(url), url).toBe("o/r");
    expect(githubRepositoryOf("https://example.com/o/r.git")).toBeNull();
  });
});

describe("doctor --online", () => {
  const SECRET = "never-print-this-value";
  /** Canned answers, by the start of the command line; a function may throw. */
  const github = (changes: Record<string, string | Error> = {}): Run => {
    const env = `gh api --paginate repos/${SOURCE_REPOSITORY}`;
    const answers: Record<string, string | Error> = {
      [`npm view ${KIT_NAME} version`]: `${KIT_VERSION}\n`,
      "gh repo view": JSON.stringify({ nameWithOwner: SOURCE_REPOSITORY, defaultBranchRef: { name: "main" } }),
      [`${env}/actions/variables --jq .variables[].name`]: PUBLISH_VARIABLES.join("\n"),
      [`${env}/actions/organization-variables --jq .variables[].name`]: "",
      [`${env}/environments --jq`]: "npm\nstaging-candidates\n",
      [`gh api repos/${SOURCE_REPOSITORY}/environments/staging-candidates/deployment-branch-policies`]: JSON.stringify({ branch_policies: [{ name: "main", type: "branch" }] }),
      [`gh api repos/${SOURCE_REPOSITORY}/environments/staging-candidates`]: JSON.stringify({ deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }),
      [`gh api repos/${SOURCE_REPOSITORY}/rules/branches/main`]: JSON.stringify([{ type: "pull_request" }]),
      ...changes,
    };
    return (command, args) => {
      const line = [command, ...args].join(" ");
      const key = Object.keys(answers).find((k) => line.startsWith(k));
      const answer = key === undefined ? new Error(`unexpected: ${line}`) : answers[key]!;
      if (answer instanceof Error) throw answer;
      return answer;
    };
  };
  const root = clientRepository();
  const online = (changes?: Record<string, string | Error>, installed = KIT_VERSION) => onlineChecks(root, github(changes), installed);
  const failing = (changes?: Record<string, string | Error>, installed?: string) => online(changes, installed).filter((r) => r.status === "missing").map((r) => r.message);
  const api = `gh api repos/${SOURCE_REPOSITORY}/environments/staging-candidates`;

  it("passes a repository whose settings are right, every check made", () => {
    expect(online().map((r) => r.status)).toStrictEqual(Array(9).fill("ok"));
  });

  it.each<[string, Record<string, string | Error>, RegExp]>([
    ["an older kit", { [`npm view ${KIT_NAME} version`]: "99.1.0" }, /99\.1\.0 is the latest; run npx --no-install illustrations upgrade 99\.1\.0$/],
    ["another repository", { "gh repo view": JSON.stringify({ nameWithOwner: "sample-org/renamed", defaultBranchRef: { name: "main" } }) }, /sourceRepository is sample-org\/sample-illustrations, but this GitHub repository is sample-org\/renamed/],
    ["another default branch", { "gh repo view": JSON.stringify({ nameWithOwner: SOURCE_REPOSITORY, defaultBranchRef: { name: "trunk" } }) }, /^The default branch is trunk/],
    ["a missing variable", { [`gh api --paginate repos/${SOURCE_REPOSITORY}/actions/variables --jq .variables[].name`]: PUBLISH_VARIABLES.slice(1).join("\n") }, /^Variable DEFINITION_PUBLISH_ENABLED does not exist/],
    ["no environment", { [`gh api --paginate repos/${SOURCE_REPOSITORY}/environments --jq`]: "npm\n" }, /^Environment staging-candidates does not exist\. Create it, limited to main, before the publishing role exists/],
    ["an unprotected environment", { [api]: JSON.stringify({ deployment_branch_policy: null }), [`${api}/deployment-branch-policies`]: "{}" }, /must allow deployments from the branch main only .*; it has no branch list$/],
    ["an environment open to another branch", { [`${api}/deployment-branch-policies`]: JSON.stringify({ branch_policies: [{ name: "main", type: "branch" }, { name: "v*", type: "tag" }] }) }, /it allows branch main, tag v\*$/],
    ["no ruleset", { [`gh api repos/${SOURCE_REPOSITORY}/rules/branches/main`]: "[]" }, /^No ruleset applies to the default branch main$/],
  ])("finds %s", (_what, changes, message) => {
    const found = failing(changes);
    expect(found.some((m) => message.test(m)), found.join("\n")).toBe(true);
  });

  it("accepts variables set for the organization", () => {
    const variables = `gh api --paginate repos/${SOURCE_REPOSITORY}/actions`;
    expect(failing({ [`${variables}/variables --jq .variables[].name`]: "DEFINITION_PUBLISH_ROLE_ARN", [`${variables}/organization-variables --jq .variables[].name`]: PUBLISH_VARIABLES.join("\n") })).toStrictEqual([]);
  });

  it("notes, and does not fail on, what it cannot ask", () => {
    const enoent = Object.assign(new Error(SECRET), { code: "ENOENT" });
    const without = online({ [`npm view ${KIT_NAME} version`]: enoent, "gh repo view": enoent });
    expect(without.map((r) => r.status)).toStrictEqual(["info", "info"]);
    expect(without[1]!.message).toMatch(/gh command is not installed/);
    const refused = online({ [`gh api --paginate repos/${SOURCE_REPOSITORY}/actions/variables`]: new Error(SECRET), [`gh api --paginate repos/${SOURCE_REPOSITORY}/actions/variables --jq .variables[].name`]: new Error(SECRET) });
    expect(refused.filter((r) => r.status === "info")).toHaveLength(1);
    expect(JSON.stringify([without, refused])).not.toContain(SECRET);
  });

  describe("with release channels", () => {
    const channelRoot = clientRepository();
    edit(channelRoot, ".github/workflows/ci.yml", (t) => t.replace("      - main\n", "      - main\n      - preview/**\n"));
    edit(channelRoot, ".github/workflows/release.yml", (t) =>
      t.replace("      - main\n", "      - main\n      - preview/**\n").replace("      bucket: ${{ vars.DEFINITION_BUCKET }}\n", "      bucket: ${{ vars.DEFINITION_BUCKET }}\n      preview-role-arn: ${{ vars.DEFINITION_PREVIEW_PUBLISH_ROLE_ARN }}\n"),
    );
    const preview = `gh api repos/${SOURCE_REPOSITORY}/environments/staging-preview-pdfs`;
    const right = {
      [`gh api --paginate repos/${SOURCE_REPOSITORY}/actions/variables --jq .variables[].name`]: [...PUBLISH_VARIABLES, "DEFINITION_PREVIEW_PUBLISH_ROLE_ARN"].join("\n"),
      [`gh api --paginate repos/${SOURCE_REPOSITORY}/environments --jq`]: "npm\nstaging-candidates\nstaging-preview-pdfs\n",
      [`${preview}/deployment-branch-policies`]: JSON.stringify({ branch_policies: [{ name: "preview/next", type: "branch" }] }),
      [preview]: JSON.stringify({ deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }),
      [`gh api repos/${SOURCE_REPOSITORY}/rules/branches/preview%2Fnext`]: JSON.stringify([{ type: "pull_request" }]),
    };
    const channelOnline = (changes: Record<string, string | Error> = {}) => onlineChecks(channelRoot, github({ ...right, ...changes }));
    const channelFailing = (changes: Record<string, string | Error> = {}) => channelOnline(changes).filter((r) => r.status === "missing").map((r) => r.message);

    it("passes the offline checks", async () => {
      expect(await missing(channelRoot)).toStrictEqual([]);
    });

    it("checks the preview environment, limited to the known channels' branches, the preview role variable and a ruleset on preview/next", () => {
      expect(channelOnline().map((r) => r.status)).toStrictEqual(Array(12).fill("ok"));
      expect(channelOnline().map((r) => r.message)).toContain("Environment staging-preview-pdfs is limited to preview/next");
      expect(channelOnline().map((r) => r.message)).toContain("A ruleset applies to preview/next");
      expect(channelFailing({ [`gh api --paginate repos/${SOURCE_REPOSITORY}/actions/variables --jq .variables[].name`]: PUBLISH_VARIABLES.join("\n") })).toStrictEqual([
        "Variable DEFINITION_PREVIEW_PUBLISH_ROLE_ARN does not exist (Settings, Secrets and variables, Actions, Variables)",
      ]);
      expect(channelFailing({ [`gh api --paginate repos/${SOURCE_REPOSITORY}/environments --jq`]: "staging-candidates\n" })).toStrictEqual([
        "Environment staging-preview-pdfs does not exist. Create it, limited to preview/next, before the preview publishing role exists: GitHub creates an unprotected one on first use",
      ]);
      const rule = "Environment staging-preview-pdfs must allow deployments from the branch preview/next, or the branch preview/* only (selected branches)";
      const branches = (...names: string[]) => ({ [`${preview}/deployment-branch-policies`]: JSON.stringify({ branch_policies: names.map((name) => ({ name, type: name.startsWith("v") ? "tag" : "branch" })) }) });
      for (const names of [["preview/*", "main"], ["preview/next", "preview/*"], ["preview/next", "preview/beta"], ["preview/beta"], ["*"], ["**"], ["preview/**"], ["main"], ["v*"], []]) {
        expect(channelFailing(branches(...names)), names.join(", ")).toStrictEqual([expect.stringMatching(new RegExp(`^${rule.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}; it allows `))]);
      }
      expect(channelFailing({ [preview]: JSON.stringify({ deployment_branch_policy: null }) })).toStrictEqual([`${rule}; it has no branch list`]);
      // Protected branches only: no list of its own.
      expect(channelFailing({ [preview]: JSON.stringify({ deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } }) })).toStrictEqual([`${rule}; it has no branch list`]);
    });

    it("accepts preview/* too, with a note on what it allows", () => {
      const results = channelOnline({ [`${preview}/deployment-branch-policies`]: JSON.stringify({ branch_policies: [{ name: "preview/*", type: "branch" }] }) });
      expect(results.filter((r) => r.status === "missing")).toStrictEqual([]);
      expect(results.map((r) => r.message)).toContain("Environment staging-preview-pdfs is limited to preview/*");
      expect(results.filter((r) => r.status === "info").map((r) => r.message)).toStrictEqual([
        expect.stringMatching(/^Environment staging-preview-pdfs allows preview\/\*: a sibling branch \(preview\/other\) could then publish .* restricts who can create preview\/\*\* branches$/),
      ]);
    });

    it("finds no ruleset on preview/next, and notes when it cannot ask", () => {
      const api = `gh api repos/${SOURCE_REPOSITORY}/rules/branches/preview%2Fnext`;
      expect(channelFailing({ [api]: "[]" })).toStrictEqual([
        "No ruleset applies to preview/next: anyone with write access can push to it, and so publish <clientKey>--next--* to staging. Add one with the same rules as main",
      ]);
      expect(channelOnline({ [api]: new Error("403") }).filter((r) => r.status !== "ok").map((r) => r.message)).toStrictEqual([
        "Could not read the rules of preview/next from GitHub (it may need more access); not checked",
      ]);
    });

    it("does not ask for the preview set-up when the release workflow runs on main only", () => {
      expect(online().map((r) => r.message).join("\n")).not.toMatch(/preview/);
    });

    it("prints the definition keys of the channel it is given", async () => {
      const keys = async (channel: Parameters<typeof commandChannel>[0], env: NodeJS.ProcessEnv) =>
        (await doctorChecks(channelRoot, { channel: commandChannel(channel, env) })).filter((r) => /Definition keys/.test(r.message)).map((r) => r.message);
      expect(await keys("next", { GITHUB_ACTIONS: "" })).toStrictEqual(["Channel: next, names <clientKey>--next--<productKey> (--channel next). Definition keys: sample-carrier--next--sample-document"]);
      expect(await keys(undefined, { GITHUB_ACTIONS: "true", GITHUB_REF: "refs/heads/main" })).toStrictEqual([
        "Channel: none, plain names <clientKey>--<productKey> as main publishes (branch main). Definition keys: sample-carrier--sample-document",
      ]);
      expect((await doctorChecks(channelRoot)).some((r) => /Definition keys/.test(r.message))).toBe(false);
    });

    it("from the command line: --channel, and refuses an unknown one", () => {
      const run = illustrations(channelRoot, ["doctor", "--channel", "next"]);
      expect(run.stdout).toMatch(/Definition keys: sample-carrier--next--sample-document/);
      const refused = illustrations(channelRoot, ["doctor", "--channel", "beta"]);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toMatch(/"beta" is not a known release channel \(known: next, dev\)/);
    });
  });

  describe("with Dev builds", () => {
    const devRoot = clientRepository();
    const caller = readFileSync(join(devRoot, ".github/workflows/release.yml"), "utf8");
    const version = /publish-release\.yml@(v[^\s]+)/.exec(caller)![1]!;
    writeFileSync(
      join(devRoot, ".github/workflows/pdf-dev.yml"),
      `name: PDF Dev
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
    uses: Illustration-innovators/illustrations-kit/.github/workflows/publish-dev.yml@${version}
    permissions:
      contents: read
      id-token: write
    with:
      dev-role-arn: \${{ vars.DEFINITION_DEV_PUBLISH_ROLE_ARN }}
      aws-region: \${{ vars.DEFINITION_AWS_REGION }}
      bucket: \${{ vars.DEFINITION_BUCKET }}
`,
    );
    const dev = `gh api repos/${SOURCE_REPOSITORY}/environments/staging-dev`;
    const right = {
      [`gh api --paginate repos/${SOURCE_REPOSITORY}/actions/variables --jq .variables[].name`]: [...PUBLISH_VARIABLES, "DEFINITION_DEV_PUBLISH_ROLE_ARN"].join("\n"),
      [`gh api --paginate repos/${SOURCE_REPOSITORY}/environments --jq`]: "npm\nstaging-candidates\nstaging-dev\n",
      [`${dev}/deployment-branch-policies`]: JSON.stringify({ branch_policies: [{ name: "*", type: "branch" }, { name: "**/*", type: "branch" }] }),
      [dev]: JSON.stringify({ deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }),
    };
    const devOnline = (changes: Record<string, string | Error> = {}) => onlineChecks(devRoot, github({ ...right, ...changes }));

    it("passes the offline checks", async () => {
      expect(await missing(devRoot)).toStrictEqual([]);
    });

    it("checks staging-dev, limited to the branch patterns * and **/*, and notes a missing Dev role variable", () => {
      const results = devOnline();
      expect(results.filter((r) => r.status !== "ok")).toStrictEqual([]);
      expect(results.map((r) => r.message)).toContain("Environment staging-dev is limited to *, **/*");
      expect(results.map((r) => r.message)).toContain("Variable DEFINITION_DEV_PUBLISH_ROLE_ARN exists");
      const without = devOnline({ [`gh api --paginate repos/${SOURCE_REPOSITORY}/actions/variables --jq .variables[].name`]: PUBLISH_VARIABLES.join("\n") });
      expect(without.filter((r) => r.status === "missing")).toStrictEqual([]);
      expect(without.filter((r) => r.status === "info").map((r) => r.message)).toStrictEqual([expect.stringMatching(/^Variable DEFINITION_DEV_PUBLISH_ROLE_ARN does not exist, so branch pushes publish no Dev build/)]);
      const failing = (changes: Record<string, string | Error>) => devOnline(changes).filter((r) => r.status === "missing").map((r) => r.message);
      expect(failing({ [`gh api --paginate repos/${SOURCE_REPOSITORY}/environments --jq`]: "staging-candidates\n" })).toStrictEqual([
        "Environment staging-dev does not exist. Create it, limited to *, **/*, before the Dev publishing role exists: GitHub creates an unprotected one on first use",
      ]);
      const policies = (...p: [string, string][]) => ({ [`${dev}/deployment-branch-policies`]: JSON.stringify({ branch_policies: p.map(([name, type]) => ({ name, type })) }) });
      for (const p of [[["*", "branch"]], [["*", "branch"], ["**/*", "branch"], ["v*", "tag"]], [["*", "branch"], ["**/*", "tag"]], [["**", "branch"]]] as [string, string][][]) {
        expect(failing(policies(...p)), JSON.stringify(p)).toStrictEqual([expect.stringMatching(/^Environment staging-dev must allow deployments from the branch \* and the branch \*\*\/\* only \(selected branches\); it allows /)]);
      }
    });

    it("notes a missing staging-dev while the Dev role variable is unset, and fails once it is set; wrong patterns always fail", () => {
      const vars = { [`gh api --paginate repos/${SOURCE_REPOSITORY}/actions/variables --jq .variables[].name`]: PUBLISH_VARIABLES.join("\n") };
      const noEnv = { [`gh api --paginate repos/${SOURCE_REPOSITORY}/environments --jq`]: "staging-candidates\n" };
      const unset = devOnline({ ...vars, ...noEnv });
      expect(unset.filter((r) => r.status === "missing")).toStrictEqual([]);
      expect(unset.filter((r) => r.status === "info").map((r) => r.message)).toContain(
        "Environment staging-dev does not exist yet. Create it, limited to *, **/*, before the Dev publishing role exists and before DEFINITION_DEV_PUBLISH_ROLE_ARN is set",
      );
      expect(devOnline(noEnv).filter((r) => r.status === "missing").map((r) => r.message)).toStrictEqual([
        "Environment staging-dev does not exist. Create it, limited to *, **/*, before the Dev publishing role exists: GitHub creates an unprotected one on first use",
      ]);
      const wrong = devOnline({ ...vars, [`${dev}/deployment-branch-policies`]: JSON.stringify({ branch_policies: [{ name: "*", type: "branch" }] }) });
      expect(wrong.filter((r) => r.status === "missing").map((r) => r.message)).toStrictEqual([expect.stringMatching(/^Environment staging-dev must allow deployments from the branch \* and the branch \*\*\/\* only/)]);
    });

    it("does not ask for the Dev set-up without a Dev caller", () => {
      expect(online().map((r) => r.message).join("\n")).not.toMatch(/staging-dev|DEFINITION_DEV/);
    });

    it("prints the Dev definition keys of a branch", async () => {
      const run = illustrations(devRoot, ["doctor", "--channel", "dev", "--branch", "fix-rounding"]);
      expect(run.stdout).toMatch(/Channel: dev, names <clientKey>--dev--<productKey> for branch fix-rounding \(--channel dev --branch fix-rounding\)\. Definition keys: sample-carrier--dev--sample-document/);
    });
  });

  it("orders versions", () => {
    expect([olderVersion("0.9.0", "0.10.0"), olderVersion("1.0.0", "0.10.0"), olderVersion("1.0.0", "1.0.0")]).toStrictEqual([true, false, false]);
  });
});

describe("upgrade", () => {
  it("takes one exact version", () => {
    const root = clientRepository();
    for (const args of [[], ["latest"], ["^1.0.0"], ["1.0.0", "2.0.0"], ["1.0.0; echo x"]]) expect(illustrations(root, ["upgrade", ...args]).stderr).toBe("Give one exact version, for example: upgrade 0.2.0\n");
  });
});
