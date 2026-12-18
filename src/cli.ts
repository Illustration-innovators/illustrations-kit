/* The kit's command line, `illustrations` (bin/illustrations.mjs).

   Commands that act on a repository use the nearest folder, at or above the
   current one, whose package.json has illustrata.sourceRepository, or the
   folder given with --root (src/root.ts). A product key is the name of a
   folder under its products/ (or illustrata.productsFolder, src/layout.ts)
   that has a product.ts (src/targets.ts). Where
   a command's product key is in square brackets, it may be left out: the
   command then acts on every product. USAGE below lists the commands;
   README.md and docs/WORKING.md describe them.

   Building: the source commit is HEAD when the working tree is clean
   (untracked files count) and, in CI, HEAD equals GITHUB_SHA
   (src/source.ts). Otherwise sourceCommit is null and the publisher refuses
   the release. In GitHub Actions the repository package.json names must be
   the one the run is for. For a product with review.ts the build also
   prints every saved case in design mode with Typst (src/design-check.ts);
   --skip-design-print leaves that out (the publish job, which has no
   Typst).

   Release channels (src/channels.ts): build-release, publish and doctor
   take --channel <name> to build or check a channel's names
   (<clientKey>--<channel>--<productKey>) locally, and a Dev build's branch
   with --channel dev --branch <name>. In GitHub Actions the channel comes
   only from the run's branch (GITHUB_REF), and --channel is refused but for
   --channel dev, which builds Dev names for the run's branch. Each prints
   the channel it uses.

   What the publish job runs, build-release --skip-design-print and publish,
   loads no npm package but esbuild, TypeScript and (to build) tsx. So the
   modules that use pdf.js or the YAML parser are imported only by the
   commands that need them; tests/cli.test.ts holds the static imports to
   that. */

import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import type { CheckResult } from "./doctor.ts";
import { channelLine, commandChannel, DEV_CHANNEL, stripRefused, type ChannelChoice } from "./channels.ts";
import { approveFixtures } from "./fixtures.ts";
import { productPath, productsFolderOf } from "./layout.ts";
import { EXACT_VERSION, KIT_NAME, KIT_VERSION } from "./package.ts";
import { findProjectRoot, projectRootAt, sourceRepositoryOf } from "./root.ts";
import { checkSourceRepository, expectedRepositoryFromEnv, git, sourceCommitFor } from "./source.ts";
import {
  buildRelease,
  checkModel,
  checkProduct,
  fixtureOperation,
  loadProduct,
  loadSourceLogic,
  productDirFor,
  verifyReleaseDir,
  type BuildInfo,
  type ReleaseSource,
} from "./release.ts";
import { syncRepository } from "./sync.ts";
import { onlyProductKey, optionArgs, parseArgs, printTarget, productsFor, toolTargets } from "./targets.ts";
import { clientKeys, isTemplate, templateGuardProblems } from "./template-guard.ts";
import { registerTypeScript, runTypeScript } from "./typescript.ts";

export const USAGE = `${KIT_NAME} ${KIT_VERSION}

Usage: npx --no-install illustrations <command> [--root <repository folder>]

Products
  build-release [productKey] [--out <dir>] [--skip-design-print] [--channel <name> [--branch <name>]]
      Build and verify dist/releases/<definitionKey>/<releaseId>/ (or under --out);
      --channel builds a release channel's names, <clientKey>--<channel>--<productKey>;
      --channel dev --branch <name> a Dev build of that branch
  approve-fixtures [productKey]
      Run every saved case and write its approved model, fixtures/<case>.model.json
  print [productKey] <case> [--document <name>] [--out <file.pdf>] [--png <dir>] [--design]
      Print one saved case with Typst
  approve-pages [productKey] [--document <name>]
      Print every saved case and write its page text
  capture [productKey] [--case <name,...>] [--new <folder>]
      Send the saved cases' requests to Coherent again, through the portal, or capture new ones
  copy-typst [productKey] [--document <name>]
      Copy the kit's lib/review.typ into the document (no key: every product with review.ts)
  tool <name> [productKey]
      Run products/<productKey>/tools/<name>.ts (or <productsFolder>/...)

Releases
  verify-release <releaseDir>
      Check a built release folder against its release.json
  publish <releasesDir> (--bucket <name> | --check) [--channel <name> [--branch <name>]]
      Publish every release in the folder, or only check them

Repository
  check-workflows                 .github/workflows/ follows the kit's rules
  template-guard [--template]     No product keeps the template's client key
  sync [--strict]                 Update the workflow tags and AGENTS.md's shared section
                                  to the installed kit; --strict only checks
  doctor [--online] [--template] [--channel <name> [--branch <name>]]
                                  Check the whole set-up; --online asks npm and GitHub too
  upgrade <version>               Install exactly that kit version, then sync`;

/** A build's summary from its commit message: the title (for a pull
 *  request's merge commit, the first line of its body), white space and
 *  controls as single spaces, trimmed, at most 200 characters. For a Dev
 *  build the characters the Dev rule refuses are removed as well
 *  (src/channels.ts), and none is left by cutting at 200, so a commit
 *  title with one never fails the run; other builds are unchanged. */
export function buildSummary(message: string, dev: boolean): string {
  const [subject = "", ...body] = message.split(/\r?\n/);
  const title = /^Merge pull request #[1-9]\d* from .+$/.test(subject.trim()) ? (body.find((l) => l.trim()) ?? subject) : subject;
  if (!dev) return title.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, 200).trimEnd() || "(no commit message)";
  const spaced = title.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ");
  const kept = stripRefused(spaced).replace(/ {2,}/g, " ").trim();
  return stripRefused(kept.slice(0, 200)).trimEnd() || "(no commit message)";
}

/** CI build details, as the client SDK records them. Only in GitHub Actions. */
function buildInfo(repoRoot: string, commit: string | null, dev: boolean): BuildInfo | undefined {
  if (process.env.GITHUB_ACTIONS !== "true") return undefined;
  const number = process.env.GITHUB_RUN_NUMBER ?? "";
  const runId = process.env.GITHUB_RUN_ID ?? "";
  if (!/^[1-9]\d*$/.test(number) || !/^[1-9]\d{0,19}$/.test(runId)) throw new Error("GITHUB_RUN_NUMBER or GITHUB_RUN_ID is not set correctly");
  const message = commit ? (git(repoRoot, ["log", "-1", "--format=%B", commit]) ?? "") : "";
  const summary = buildSummary(message, dev);
  // Whole seconds, as the format's example: 2026-11-17T00:00:00Z
  const builtAt = `${new Date().toISOString().slice(0, 19)}Z`;
  return { number: Number(number), runId, builtAt, summary };
}

/** A Dev build's release.json source, from GitHub Actions' run (the
 *  portal's form, ReleaseSource). None outside GitHub Actions or for any
 *  other build. */
export function devSourceInfo(channel: ChannelChoice, env: NodeJS.ProcessEnv = process.env): ReleaseSource | undefined {
  if (env.GITHUB_ACTIONS !== "true" || channel.channel !== DEV_CHANNEL || channel.ref === undefined) return undefined;
  const repositoryId = env.GITHUB_REPOSITORY_ID ?? "";
  const runId = env.GITHUB_RUN_ID ?? "";
  const runAttempt = env.GITHUB_RUN_ATTEMPT ?? "";
  if (!/^[1-9]\d{0,15}$/.test(repositoryId) || !/^[1-9]\d{0,19}$/.test(runId) || !/^[1-9]\d{0,3}$/.test(runAttempt)) {
    throw new Error("GITHUB_REPOSITORY_ID, GITHUB_RUN_ID or GITHUB_RUN_ATTEMPT is not set correctly");
  }
  return { channel: DEV_CHANNEL, ref: channel.ref, repositoryId: Number(repositoryId), runId, runAttempt: Number(runAttempt) };
}

async function buildOne(repoRoot: string, productKey: string, out: string | undefined, source: { repository: string; commit: string | null; note: string }, designPrint: boolean, channel: ChannelChoice) {
  const built = await buildRelease({
    repoRoot,
    productKey,
    outRoot: out ? resolve(out) : undefined,
    sourceRepository: source.repository,
    sourceCommit: source.commit,
    build: buildInfo(repoRoot, source.commit, channel.channel === DEV_CHANNEL),
    channel: channel.channel,
    ...(channel.channel === DEV_CHANNEL ? { ref: channel.ref, source: devSourceInfo(channel) } : {}),
  });
  const problems = verifyReleaseDir(built.dir);
  if (problems.length) throw new Error(`The release folder does not verify:\n${problems.join("\n")}`);
  console.log(`Built ${built.manifest.definitionKey} release ${built.manifest.releaseId}`);
  console.log(`  ${built.dir}`);
  console.log(`  ${built.manifest.files.length} files; documents: ${Object.keys(built.manifest.documents).join(", ") || "none"}`);
  console.log(`  ${source.note}`);
  for (const w of built.warnings) console.warn(`Warning: ${w}`);
  if (built.review) {
    const onBase = built.designModels.filter((m) => m.base !== m.name).length;
    console.log(`  review.json; design mode checked for ${built.designModels.length - onBase} saved cases, ${onBase} also on their base case's answers`);
    if (designPrint) {
      const product = await loadProduct(repoRoot, productKey);
      const { checkDesignPrints } = await import("./design-check.ts");
      const printed = await checkDesignPrints(repoRoot, product, built.review, built.designModels, productDirFor(repoRoot, productKey));
      console.log(`  design mode printed: ${printed.join(", ")}`);
    } else {
      console.log("  design mode not printed (--skip-design-print)");
    }
  }
}

async function approveOne(repoRoot: string, productKey: string) {
  const product = await loadProduct(repoRoot, productKey);
  const productProblems = checkProduct(product);
  if (productProblems.length) throw new Error(`${productPath(repoRoot, productKey)}/product.ts:\n${productProblems.join("\n")}`);
  const logic = await loadSourceLogic(repoRoot, productKey);
  const operation = fixtureOperation(product);
  const written = approveFixtures(productDirFor(repoRoot, productKey), product, logic, operation, (model) =>
    checkModel(product, operation, model).map((p) => `${p.path}: ${p.message}`),
  );
  console.log(`Wrote ${written.length} approved models in ${productPath(repoRoot, productKey)}/fixtures/. Review the diff before committing.`);
}

/** Runs npm, npx or gh in the repository (npm and npx are .cmd files on
 *  Windows, which only a shell runs; every argument here is fixed text or a
 *  checked version). */
const program = (command: string) => ({ command, shell: process.platform === "win32" && command !== "gh" });

function runProgram(repoRoot: string, name: string, args: string[]): void {
  const { command, shell } = program(name);
  execFileSync(command, args, { cwd: repoRoot, shell, stdio: "inherit" });
}

const readProgram = (repoRoot: string) => (name: string, args: string[]): string => {
  const { command, shell } = program(name);
  return execFileSync(command, args, { cwd: repoRoot, shell, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
};

function printResults(results: CheckResult[]) {
  for (const [status, title] of [["ok", "OK"], ["info", "Note"], ["missing", "Missing"]] as const) {
    const group = results.filter((r) => r.status === status);
    if (group.length) console.log(`${title}\n${group.map((r) => `  ${r.message}`).join("\n")}`);
  }
}

const list = (problems: string[]) => {
  if (problems.length) throw new Error(problems.join("\n"));
};

export async function main(argv: string[]): Promise<void> {
  const [command, ...given] = argv;
  if (command === undefined || command === "help" || command === "--help") {
    console.log(USAGE);
    return;
  }
  if (command === "--version") {
    console.log(KIT_VERSION);
    return;
  }

  /** The command's arguments: `--name value` options and flags, with the
   *  repository's root. Refuses anything else. */
  const read = (options: readonly string[], flags: readonly string[] = []) => {
    const parsed = parseArgs(given.filter((a) => !flags.includes(a)), [...options, "--root"]);
    const { "--root": root, ...rest } = parsed.options;
    return { positionals: parsed.positionals, options: rest, has: (flag: string) => given.includes(flag), repoRoot: root === undefined ? findProjectRoot() : projectRootAt(root) };
  };
  const none = (positionals: string[]) => {
    if (positionals.length) throw new Error(`${command} takes no ${positionals.join(" ")}`);
  };

  switch (command) {
    case "build-release": {
      const { positionals, options, has, repoRoot } = read(["--out", "--channel", "--branch"], ["--skip-design-print"]);
      const keys = productsFor(repoRoot, onlyProductKey(command, positionals));
      const channel = commandChannel(options["--channel"], process.env, options["--branch"]);
      const repository = sourceRepositoryOf(repoRoot);
      checkSourceRepository(repository, expectedRepositoryFromEnv());
      const source = { repository, ...sourceCommitFor(repoRoot) };
      console.log(channelLine(channel));
      await registerTypeScript(repoRoot);
      for (const key of keys) await buildOne(repoRoot, key, options["--out"], source, !has("--skip-design-print"), channel);
      return;
    }
    case "approve-fixtures": {
      const { positionals, repoRoot } = read([]);
      const keys = productsFor(repoRoot, onlyProductKey(command, positionals));
      await registerTypeScript(repoRoot);
      for (const key of keys) await approveOne(repoRoot, key);
      return;
    }
    case "print": {
      const { positionals, options, has, repoRoot } = read(["--document", "--out", "--png"], ["--design"]);
      const { productKey, caseName } = printTarget(repoRoot, positionals);
      await registerTypeScript(repoRoot);
      return (await import("./print.ts")).runPrintCommand(repoRoot, command, productKey, [caseName, ...optionArgs(options), ...(has("--design") ? ["--design", "yes"] : [])]);
    }
    case "approve-pages": {
      const { positionals, options, repoRoot } = read(["--document"]);
      const keys = productsFor(repoRoot, onlyProductKey(command, positionals));
      await registerTypeScript(repoRoot);
      const { runPrintCommand } = await import("./print.ts");
      for (const key of keys) await runPrintCommand(repoRoot, command, key, optionArgs(options));
      return;
    }
    case "capture": {
      const { positionals, options, repoRoot } = read(["--new", "--case"]);
      const keys = productsFor(repoRoot, onlyProductKey(command, positionals));
      if (options["--new"] && keys.length !== 1) throw new Error("--new needs one product key");
      const only = options["--case"]?.split(",").map((s) => s.trim()).filter(Boolean);
      await registerTypeScript(repoRoot);
      const { captureCommand } = await import("./capture.ts");
      const { runPrintCommand } = await import("./print.ts");
      for (const key of keys) {
        await captureCommand(repoRoot, key, { newFolder: options["--new"] ? resolve(options["--new"]) : undefined, only });
        await approveOne(repoRoot, key);
        await runPrintCommand(repoRoot, "approve-pages", key, []);
      }
      console.log(`Read the whole diff (git diff ${productsFolderOf(repoRoot)}/*/fixtures) before committing: a changed number is a changed illustration.`);
      return;
    }
    case "copy-typst": {
      const { positionals, options, repoRoot } = read(["--document"]);
      const key = onlyProductKey(command, positionals);
      if (options["--document"] && key === undefined) throw new Error("--document needs a product key");
      const { copyReviewTyp, hasReview } = await import("./copy-typst.ts");
      const keys = productsFor(repoRoot, key).filter((k) => key !== undefined || hasReview(repoRoot, k));
      if (keys.length === 0) throw new Error("No product has review.ts; name the product to copy the file into");
      await registerTypeScript(repoRoot);
      for (const k of keys) console.log(await copyReviewTyp(repoRoot, k, options["--document"]));
      return;
    }
    case "tool": {
      const { positionals, repoRoot } = read([]);
      const { tool, productKeys } = toolTargets(repoRoot, positionals);
      for (const key of productKeys) {
        console.log(`${key}: tools/${tool}.ts`);
        runTypeScript(repoRoot, join(productDirFor(repoRoot, key), "tools", `${tool}.ts`));
      }
      return;
    }
    case "verify-release": {
      const [target] = given;
      if (!target) throw new Error("Usage: verify-release <releaseDir>");
      list(verifyReleaseDir(resolve(target)));
      console.log("The release folder verifies.");
      return;
    }
    case "publish": {
      const [target, ...rest] = given;
      return (await import("./publish.ts")).publishCommand(target, rest);
    }
    case "check-workflows": {
      const { positionals, repoRoot } = read([]);
      none(positionals);
      const { checkClientWorkflows } = await import("./check-workflows.ts");
      list(checkClientWorkflows(repoRoot).map((p) => `${p.file}:${p.line}: ${p.message}`));
      console.log("The workflows follow the rules.");
      return;
    }
    case "template-guard": {
      const { positionals, repoRoot } = read([], ["--template"]);
      none(positionals);
      if (isTemplate(given)) {
        console.log("Template repository: not checked.");
        return;
      }
      await registerTypeScript(repoRoot);
      list(templateGuardProblems(await clientKeys(repoRoot), productsFolderOf(repoRoot)));
      console.log("No product has the template's client key.");
      return;
    }
    case "sync": {
      const { positionals, has, repoRoot } = read([], ["--strict"]);
      none(positionals);
      const { problems, changes } = syncRepository(repoRoot, !has("--strict"));
      for (const change of changes) console.log(change);
      list(problems.map((p) => (has("--strict") ? `${p}; run npx --no-install illustrations sync` : p)));
      console.log(`In step with ${KIT_NAME} ${KIT_VERSION}.`);
      return;
    }
    case "doctor": {
      const { positionals, options, has, repoRoot } = read(["--channel", "--branch"], ["--online", "--template"]);
      none(positionals);
      const channel = commandChannel(options["--channel"], process.env, options["--branch"]);
      await registerTypeScript(repoRoot);
      const { doctorChecks, onlineChecks } = await import("./doctor.ts");
      const results = await doctorChecks(repoRoot, { template: isTemplate(given), channel });
      if (has("--online")) results.push(...onlineChecks(repoRoot, readProgram(repoRoot)));
      printResults(results);
      const count = results.filter((r) => r.status === "missing").length;
      if (count) throw new Error(`${count} missing.`);
      return;
    }
    case "upgrade": {
      const { positionals, repoRoot } = read([]);
      const version = positionals[0] ?? "";
      if (positionals.length !== 1 || !EXACT_VERSION.test(version)) throw new Error("Give one exact version, for example: upgrade 0.2.0");
      runProgram(repoRoot, "npm", ["install", "--save-dev", "--save-exact", `${KIT_NAME}@${version}`]);
      // The version just installed writes its own tags and shared section.
      runProgram(repoRoot, "npx", ["--no-install", "illustrations", "sync"]);
      console.log("Now run the checks and compare the release IDs (npx --no-install illustrations build-release) with the ones before the upgrade; the kit's CHANGELOG.md says when they should change.");
      return;
    }
    default:
      throw new Error(`There is no command "${command}".\n\n${USAGE}`);
  }
}

/** Runs the command line: one message and exit code 1 on failure. */
export async function runCli(argv: string[]): Promise<void> {
  try {
    await main(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
