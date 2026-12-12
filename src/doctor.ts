/* `illustrations doctor`: is this client repository set up as it must be?

   Each check gives results that are "ok", "missing" (the command fails) or
   "info". The offline checks read the repository's files, its git remote
   and the Typst program. The online ones (--online) ask npm and GitHub's gh
   command through an injectable runner; one that cannot be made (gh not
   installed, no access) is an "info", never a failure. Only the names of
   repository variables are read, never their values. */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkClientWorkflows } from "./check-workflows.ts";
import { hasReview, reviewedDocument, reviewTypState } from "./copy-typst.ts";
import { importFenceProblems } from "./import-fence.ts";
import { isObject } from "./json.ts";
import { DEFAULT_PRODUCTS_FOLDER, ILLUSTRATA_KEYS, layoutProblems, repoLayout, unknownIllustrataKeys } from "./layout.ts";
import { EXACT_VERSION, KIT_NAME, KIT_VERSION } from "./package.ts";
import { typstProgram, typstVersion } from "./print.ts";
import { checkProduct, loadProduct, productDirFor } from "./release.ts";
import { readPackageJson, sourceRepositoryOf } from "./root.ts";
import { git } from "./source.ts";
import { syncRepository } from "./sync.ts";
import { listProducts, misnamedProducts } from "./targets.ts";
import { clientKeys, TEMPLATE_CLIENT_KEY, templateGuardProblems } from "./template-guard.ts";

export interface CheckResult {
  status: "ok" | "missing" | "info";
  message: string;
}
const ok = (message: string): CheckResult => ({ status: "ok", message });
const missing = (message: string): CheckResult => ({ status: "missing", message });
const info = (message: string): CheckResult => ({ status: "info", message });
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const PUBLISH_ENVIRONMENT = "staging-candidates";
export const PUBLISH_VARIABLES = ["DEFINITION_PUBLISH_ENABLED", "DEFINITION_PUBLISH_ROLE_ARN", "DEFINITION_AWS_REGION", "DEFINITION_BUCKET"] as const;

/* ---------- offline ---------- */

/** <owner>/<name> from a GitHub remote's URL, or null for another host. */
export function githubRepositoryOf(remoteUrl: string): string | null {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(remoteUrl.trim());
  return m?.[1] ?? null;
}

function packageChecks(repoRoot: string): CheckResult[] {
  const out: CheckResult[] = [];
  const pkg = readPackageJson(repoRoot) ?? {};
  try {
    const repository = sourceRepositoryOf(repoRoot);
    const url = git(repoRoot, ["remote", "get-url", "origin"]);
    const remote = url ? githubRepositoryOf(url) : null;
    if (remote === null) out.push(ok(`illustrata.sourceRepository is ${repository} (no GitHub remote "origin" to compare it with)`));
    else if (remote === repository) out.push(ok(`illustrata.sourceRepository is ${repository}, as the git remote`));
    else out.push(missing(`package.json's illustrata.sourceRepository is ${repository}, but the git remote is ${remote}; they must be equal, letter case included (a release published with the wrong one cannot be corrected)`));
  } catch (error) {
    out.push(missing(messageOf(error)));
  }
  const dependencies = { ...(isObject(pkg.dependencies) ? pkg.dependencies : {}), ...(isObject(pkg.devDependencies) ? pkg.devDependencies : {}) };
  const pin = dependencies[KIT_NAME];
  if (typeof pin !== "string") out.push(missing(`package.json does not list ${KIT_NAME}`));
  else if (!EXACT_VERSION.test(pin)) out.push(missing(`package.json has ${KIT_NAME} at "${pin}"; pin an exact version (npx --no-install illustrations upgrade <version>)`));
  else if (pin !== KIT_VERSION) out.push(missing(`package.json pins ${KIT_NAME} ${pin}, but ${KIT_VERSION} is installed; run npm ci`));
  else out.push(ok(`${KIT_NAME} is pinned to ${pin}`));
  if (pkg.type !== "module") out.push(missing('package.json needs "type": "module"'));
  const scripts = isObject(pkg.scripts) ? pkg.scripts : {};
  for (const name of ["typecheck", "test"]) if (typeof scripts[name] !== "string") out.push(missing(`package.json needs a "${name}" script; the kit's workflows run it`));
  return out;
}

/** The lines .gitattributes and .gitignore must have. */
const REQUIRED_LINES: Record<string, { lines: string[]; why: string }> = {
  ".gitattributes": { lines: ["* text=auto eol=lf", "*.ttf binary", "*.otf binary", "*.png binary"], why: "the same commit must give the same bytes, and release ID, on every machine" },
  ".gitignore": { lines: ["node_modules/", "dist/", ".env"], why: "built files and local keys are never committed" },
};

function rootFileChecks(repoRoot: string): CheckResult[] {
  const out: CheckResult[] = [];
  for (const [file, { lines, why }] of Object.entries(REQUIRED_LINES)) {
    const text = existsSync(join(repoRoot, file)) ? readFileSync(join(repoRoot, file), "utf8") : "";
    const present = new Set(text.split(/\r?\n/).map((l) => l.trim().replace(/\s+/g, " ")));
    const absent = lines.filter((l) => !present.has(l));
    out.push(absent.length ? missing(`${file} needs the line${absent.length > 1 ? "s" : ""} ${absent.map((l) => `"${l}"`).join(", ")}: ${why}`) : ok(`${file} has its required lines`));
  }
  const nvmrc = existsSync(join(repoRoot, ".nvmrc")) ? readFileSync(join(repoRoot, ".nvmrc"), "utf8").trim() : "";
  const major = Number(/^v?(\d+)(\.|$)/.exec(nvmrc)?.[1] ?? 0);
  out.push(major >= 22 ? ok(`.nvmrc names Node ${nvmrc}`) : missing(".nvmrc must name Node 22 or later; the kit's workflows read it"));
  out.push(existsSync(join(repoRoot, "package-lock.json")) ? ok("package-lock.json exists") : missing("package-lock.json does not exist; the kit's workflows install with npm ci"));
  return out;
}

/** Checks the products, and returns the Typst versions they declare. */
async function productChecks(repoRoot: string, template: boolean): Promise<{ results: CheckResult[]; engines: Set<string> }> {
  const engines = new Set<string>();
  const settings = layoutProblems(repoRoot);
  if (settings.length) return { results: settings.map(missing), engines };
  const layout = repoLayout(repoRoot);
  const folder = layout.productsFolder;
  const results = misnamedProducts(repoRoot).map((name) => missing(`${folder}/${name} has a product.ts, but "${name}" is not a product key (lower-case words joined by single hyphens), so every command skips it`));
  for (const key of unknownIllustrataKeys(repoRoot)) results.push(info(`package.json's illustrata block has "${key}", which this kit does not read (it reads ${ILLUSTRATA_KEYS.join(", ")}); a typo?`));
  if (folder !== DEFAULT_PRODUCTS_FOLDER) {
    results.push(info(`Products are in ${folder}/ (package.json's illustrata.productsFolder)`));
    const dir = join(repoRoot, DEFAULT_PRODUCTS_FOLDER);
    const left = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(dir, e.name, "product.ts"))).map((e) => e.name).sort() : [];
    if (left.length) results.push(info(`${DEFAULT_PRODUCTS_FOLDER}/ still has ${left.map((k) => `${k}/product.ts`).join(", ")}, which no command reads: the products are in ${folder}/`));
  }
  if (layout.importFence) {
    results.push(info(`The import fence is on: a product imports only from its own folder${layout.contractsFolder ? `, ${layout.contractsFolder}/` : ""}, the kit, Node's built-in modules and listed packages installed in node_modules${layout.contractsFolder ? `; ${layout.contractsFolder}/ imports only itself` : ""}`));
    if (layout.contractsFolder !== null && !existsSync(join(repoRoot, layout.contractsFolder))) results.push(info(`There is no ${layout.contractsFolder}/ folder yet (package.json's illustrata.contractsFolder)`));
  } else if (layout.contractsFolder !== null) {
    results.push(info(`illustrata.contractsFolder is ${layout.contractsFolder}, but the import fence is off, so nothing is checked; set "importFence": true`));
  }
  const products = listProducts(repoRoot);
  if (products.length === 0) return { results: [...results, missing(`There are no products: no ${folder}/<key>/product.ts`)], engines };
  let keys: { productKey: string; clientKey: string }[];
  try {
    keys = await clientKeys(repoRoot);
  } catch (error) {
    return { results: [...results, missing(`A product does not load: ${messageOf(error)}`)], engines };
  }
  const guard = templateGuardProblems(keys, folder);
  if (guard.length && !template) results.push(...guard.map(missing));
  else results.push(template ? info(`Template repository: the client key "${TEMPLATE_CLIENT_KEY}" is allowed`) : ok("No product has the template's client key"));
  const distinct = [...new Set(keys.map((k) => k.clientKey))].sort();
  if (distinct.length === 1) results.push(ok(`Every product (${products.join(", ")}) has the client key "${distinct[0]}"`));
  else results.push(missing(`The products have different client keys (${distinct.join(", ")}); a repository belongs to one client`));
  for (const key of products) {
    const product = await loadProduct(repoRoot, key);
    for (const problem of checkProduct(product)) results.push(missing(`${folder}/${key}/product.ts: ${problem}`));
    if (layout.importFence) {
      const fence = await importFenceProblems(repoRoot, key);
      results.push(...(fence.length ? fence.map((p) => missing(`${p} (the import fence)`)) : [ok(`${folder}/${key} imports only from inside the import fence`)]));
    }
    for (const doc of Object.values(product.documents)) engines.add(doc.engineVersion);
    if (!hasReview(repoRoot, key)) continue;
    const suite = join(productDirFor(repoRoot, key), "tests", "design.test.ts");
    const runs = existsSync(suite) && /^\s*await designCaseSuite\(/m.test(readFileSync(suite, "utf8"));
    results.push(runs ? ok(`${folder}/${key} runs the design suite`) : missing(`${folder}/${key} has review.ts, so its tests/design.test.ts must call await designCaseSuite(...) (the kit's docs/WORKBENCH.md)`));
    try {
      const doc = await reviewedDocument(repoRoot, key);
      const state = reviewTypState(doc.dir);
      const file = `${folder}/${key}/documents/${doc.name}/lib/review.typ`;
      results.push(state === "current" ? ok(`${file} is the kit's`) : missing(`${file} is ${state === "missing" ? "missing" : "not the installed kit's"}; run npx --no-install illustrations copy-typst ${key}`));
    } catch (error) {
      results.push(missing(`${folder}/${key}: ${messageOf(error)}`));
    }
  }
  return { results, engines };
}

function typstChecks(engines: ReadonlySet<string>): CheckResult[] {
  if (engines.size === 0) return [info("No product declares a document, so Typst is not needed")];
  const wanted = [...engines].sort().join(", ");
  try {
    const version = typstVersion();
    return engines.size === 1 && engines.has(version) ? [ok(`Typst ${version}`)] : [missing(`${typstProgram()} is Typst ${version}; the products declare ${wanted}`)];
  } catch {
    return [missing(`Typst ${wanted} is not installed (as "typst" on PATH, or named by the TYPST environment variable)`)];
  }
}

/** Every offline check. The products' TypeScript must be loadable
 *  (src/typescript.ts). */
export async function doctorChecks(repoRoot: string, options: { template?: boolean } = {}): Promise<CheckResult[]> {
  const products = await productChecks(repoRoot, options.template ?? false);
  const workflows = checkClientWorkflows(repoRoot);
  const sync = syncRepository(repoRoot, false).problems;
  return [
    ...packageChecks(repoRoot),
    ...products.results,
    ...typstChecks(products.engines),
    ...(workflows.length ? workflows.map((p) => missing(`${p.file}${p.line ? `:${p.line}` : ""}: ${p.message}`)) : [ok("The workflows follow the rules (check-workflows)")]),
    ...(sync.length ? sync.map((p) => missing(`${p}; run npx --no-install illustrations sync`)) : [ok(`In step with kit ${KIT_VERSION} (sync)`)]),
    ...rootFileChecks(repoRoot),
  ];
}

/* ---------- online ---------- */

/** Runs a command in the repository and returns its output; throws when it
 *  fails (with code ENOENT when it is not installed). */
export type Run = (command: string, args: string[]) => string;

/** True when version a is older than b. A prerelease suffix is ignored. */
export function olderVersion(a: string, b: string): boolean {
  const parts = (v: string) => v.split("-")[0]!.split(".").map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]!;
  return false;
}

/** The result of a check that asks GitHub, or an "info" when it cannot. */
function asked(what: string, check: () => CheckResult[]): CheckResult[] {
  try {
    return check();
  } catch {
    return [info(`Could not read ${what} from GitHub (it may need more access); not checked`)];
  }
}

export function onlineChecks(repoRoot: string, run: Run, installed: string = KIT_VERSION): CheckResult[] {
  const out: CheckResult[] = [];
  try {
    const latest = run("npm", ["view", KIT_NAME, "version"]).trim();
    if (!EXACT_VERSION.test(latest)) out.push(info(`npm gave no version of ${KIT_NAME}; not checked`));
    else if (olderVersion(installed, latest)) out.push(missing(`${KIT_NAME} ${installed} is installed and ${latest} is the latest; run npx --no-install illustrations upgrade ${latest}`));
    else out.push(ok(`${KIT_NAME} ${installed} is the latest`));
  } catch {
    out.push(info(`Could not ask npm for the latest ${KIT_NAME}; not checked`));
  }

  let repo: string;
  let branch: string;
  try {
    const view = JSON.parse(run("gh", ["repo", "view", "--json", "nameWithOwner,defaultBranchRef"])) as { nameWithOwner?: string; defaultBranchRef?: { name?: string } };
    if (!view.nameWithOwner || !view.defaultBranchRef?.name) throw new Error("incomplete");
    repo = view.nameWithOwner;
    branch = view.defaultBranchRef.name;
  } catch (error) {
    const absent = (error as { code?: unknown }).code === "ENOENT";
    out.push(info(`${absent ? "GitHub's gh command is not installed" : "gh could not read this repository on GitHub (gh auth login)"}; its settings were not checked`));
    return out;
  }

  try {
    const declared = sourceRepositoryOf(repoRoot);
    out.push(declared === repo ? ok(`illustrata.sourceRepository is this GitHub repository (${repo})`) : missing(`package.json's illustrata.sourceRepository is ${declared}, but this GitHub repository is ${repo}; they must be equal, letter case included`));
  } catch (error) {
    out.push(missing(messageOf(error)));
  }
  out.push(branch === "main" ? ok("The default branch is main") : missing(`The default branch is ${branch}; releases are published only from main`));

  out.push(...asked("the repository variables", () => {
    // --jq keeps only the names, so no value is ever read here.
    const names = (path: string) => run("gh", ["api", "--paginate", `repos/${repo}/actions/${path}`, "--jq", ".variables[].name"]).split(/\s+/).filter(Boolean);
    const set = new Set(names("variables"));
    if (PUBLISH_VARIABLES.some((v) => !set.has(v))) {
      try {
        for (const name of names("organization-variables")) set.add(name);
      } catch {
        // No access to the organization's: the repository's are what is known.
      }
    }
    return PUBLISH_VARIABLES.map((v) => (set.has(v) ? ok(`Variable ${v} exists`) : missing(`Variable ${v} does not exist (Settings, Secrets and variables, Actions, Variables)`)));
  }));

  out.push(...asked("the environments", () => {
    const path = `repos/${repo}/environments`;
    const environments = run("gh", ["api", "--paginate", path, "--jq", ".environments[].name"]).split("\n").map((s) => s.trim());
    if (!environments.includes(PUBLISH_ENVIRONMENT)) {
      return [missing(`Environment ${PUBLISH_ENVIRONMENT} does not exist. Create it, limited to main, before the publishing role exists: GitHub creates an unprotected one on first use`)];
    }
    const environment = JSON.parse(run("gh", ["api", `${path}/${PUBLISH_ENVIRONMENT}`])) as { deployment_branch_policy?: { custom_branch_policies?: boolean } | null };
    const rule = `Environment ${PUBLISH_ENVIRONMENT} must allow deployments from the branch main only (selected branches)`;
    if (environment.deployment_branch_policy?.custom_branch_policies !== true) return [missing(`${rule}; it has no branch list`)];
    const { branch_policies: policies = [] } = JSON.parse(run("gh", ["api", `${path}/${PUBLISH_ENVIRONMENT}/deployment-branch-policies`])) as { branch_policies?: { name: string; type?: string }[] };
    const allowed = policies.map((p) => `${p.type ?? "branch"} ${p.name}`);
    return [allowed.length === 1 && allowed[0] === "branch main" ? ok(`Environment ${PUBLISH_ENVIRONMENT} is limited to main`) : missing(`${rule}; it allows ${allowed.join(", ") || "nothing"}`)];
  }));

  out.push(...asked("the default branch's rules", () => {
    const rules = JSON.parse(run("gh", ["api", `repos/${repo}/rules/branches/${encodeURIComponent(branch)}`])) as unknown;
    return [Array.isArray(rules) && rules.length ? ok(`A ruleset applies to ${branch}`) : missing(`No ruleset applies to the default branch ${branch}`)];
  }));
  return out;
}
