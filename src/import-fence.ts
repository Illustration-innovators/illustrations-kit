/* The import fence (package.json's illustrata.importFence, src/layout.ts).

   A product's files (product.ts, logic.ts, review.ts, response.ts, tests,
   tools: every TypeScript or JavaScript file in its folder) import only
   from:

   - the product's own folder;
   - the contracts folder, when package.json names one;
   - the kit (@illustrata/illustrations-kit and its entries);
   - Node's built-in modules (node:fs, path, ...);
   - packages the repository's package.json lists (dependencies,
     devDependencies, peerDependencies, optionalDependencies) that resolve
     outside the repository (into node_modules). A listed package that
     resolves to a folder of the repository (a workspace package, a link)
     is judged by the files it reaches there.

   The contracts folder's files import only other files of the contracts
   folder: no packages, not even the kit, and no Node built-ins. It is plain
   data and types, as the UI toolkit also holds it.

   Anything else is refused: an import that leaves those folders (another
   product, the screens' ui/, a shared/ or tools/ folder at the root),
   however it is reached (a link, a re-export, a chain through contracts/);
   an absolute path or file: URL; a bare name package.json does not list
   (which is how a tsconfig path alias looks) or one that does not
   resolve; react, react-dom and @illustrata/client-sdk (the screens'
   packages) from a product, listed or not; and import() or require() of
   anything but literal text, or import.meta.glob, which no check can
   follow.

   Two readings keep it, and a problem from either fails:
   - esbuild resolves every import of every file in the product's folder
     and the contracts folder, as the build does (a bundle written
     nowhere, for its metafile). It follows links, re-exports and packages
     to the files they really reach. It drops imports of types only;
   - TypeScript's parser lists every import as written, types only too
     (import type, typeof import(...), import x = require(...),
     /// <reference>), each judged by where it points.
   fencedBundleInputs applies the same rule to what went into logic.mjs.
   Typst cannot reach outside a document's folder: it prints with that
   folder as its root (src/print.ts).

   Not caught, and not tried: createRequire(...), require under another
   name, paths given to vi.mock and the like, and files read with fs. It is
   a rule for honest authors, not a security boundary. With the fence off
   (the default), nothing here runs. */

import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { build, type Metafile, type Plugin } from "esbuild";
import ts from "typescript";
import { isObject } from "./json.ts";
import { repoLayout, type RepoLayout } from "./layout.ts";
import { KIT_NAME, KIT_ROOT } from "./package.ts";
import { readPackageJson } from "./root.ts";

const SOURCE = /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/;
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;
const BUILTINS = new Set(builtinModules);

const inside = (dir: string, path: string) => path === dir || path.startsWith(dir + sep);
const slash = (path: string) => path.split(sep).join("/");

function realPath(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/** The package a bare specifier names: "@scope/name" or "name". */
export function packageNameOf(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

const isBuiltin = (specifier: string) => specifier.startsWith("node:") || BUILTINS.has(specifier) || BUILTINS.has(packageNameOf(specifier));
const isAbsoluteSpecifier = (specifier: string) => specifier.startsWith("file:") || isAbsolute(specifier) || /^[A-Za-z]:[\\/]/.test(specifier);
const isRelative = (specifier: string) => specifier === "." || specifier === ".." || specifier.startsWith("./") || specifier.startsWith("../");

/** Every package the repository's package.json lists. */
function declaredPackages(repoRoot: string): Set<string> {
  const pkg = readPackageJson(repoRoot) ?? {};
  const out = new Set<string>();
  for (const field of DEPENDENCY_FIELDS) {
    const deps = pkg[field];
    if (isObject(deps)) for (const name of Object.keys(deps)) out.add(name);
  }
  return out;
}

/** Every source file under a folder, node_modules left out, sorted. */
function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => {
      if (e.name === "node_modules") return [];
      const path = join(dir, e.name);
      if (e.isDirectory()) return sourceFiles(path);
      return e.isFile() && SOURCE.test(e.name) ? [path] : [];
    })
    .sort();
}

/* ---------- the zones ---------- */

/** Where a product's files may reach, as real paths. */
interface Zones {
  root: string;
  product: string;
  contracts: string | null;
  /** The contracts folder as messages name it: "contracts/". */
  contractsName: string | null;
  /** "the product's folder and contracts/" */
  label: string;
  declared: ReadonlySet<string>;
}

function zonesOf(repoRoot: string, productDir: string, layout: RepoLayout): Zones {
  const root = realPath(repoRoot) ?? resolve(repoRoot);
  const product = realPath(productDir) ?? join(root, relative(resolve(repoRoot), resolve(productDir)));
  const contracts = layout.contractsFolder === null ? null : (realPath(join(root, layout.contractsFolder)) ?? join(root, layout.contractsFolder));
  const contractsName = layout.contractsFolder === null ? null : `${layout.contractsFolder}/`;
  return { root, product, contracts, contractsName, label: contractsName === null ? "the product's folder" : `the product's folder and ${contractsName}`, declared: declaredPackages(repoRoot) };
}

const inContracts = (z: Zones, real: string) => z.contracts !== null && inside(z.contracts, real);
const inProduct = (z: Zones, real: string) => inside(z.product, real);

/** Why a file may not reach `target` (a real path), or null. */
function targetProblem(z: Zones, fromReal: string, targetReal: string): string | null {
  if (inContracts(z, fromReal)) return inContracts(z, targetReal) ? null : `but ${z.contractsName} imports only ${z.contractsName}`;
  return inProduct(z, targetReal) || inContracts(z, targetReal) ? null : `which is outside ${z.label}`;
}

/** The screens' packages, which a PDF product never imports, listed or
 *  not. */
export const SCREEN_PACKAGES: readonly string[] = ["react", "react-dom", "@illustrata/client-sdk"];

/** Why a file may not import a bare specifier, or null (it is then
 *  resolved, and refused if it does not resolve). */
function bareProblem(z: Zones, fromReal: string, specifier: string): string | null {
  if (inContracts(z, fromReal)) return `but ${z.contractsName} is plain data and types: no packages or Node built-ins`;
  if (isBuiltin(specifier)) return null;
  const name = packageNameOf(specifier);
  if (SCREEN_PACKAGES.includes(name)) return `but PDF products never import the screens' packages (${SCREEN_PACKAGES.join(", ")})`;
  if (name === KIT_NAME || z.declared.has(name)) return null;
  return "which is not a package package.json lists (path aliases are not allowed)";
}

const UNRESOLVED = "which does not resolve from here (not installed, or a path its package's exports do not offer); run npm ci";

/* ---------- what TypeScript reads ---------- */

/** One import as written: its text, or null for one that is not literal
 *  text (import(x), require(x), import.meta.glob). */
export interface WrittenImport {
  specifier: string | null;
  /** How it is written. */
  how: string;
}

const GLOB = "import.meta.glob(...)";

/** An expression without the parentheses, as, satisfies and ! around it. */
function unwrap(node: ts.Expression): ts.Expression {
  let n = node;
  while (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n)) n = n.expression;
  return n;
}

/** Every import a file writes, types only included. */
export function writtenImports(text: string, fileName = "file.ts"): WrittenImport[] {
  const out: WrittenImport[] = [];
  const info = ts.preProcessFile(text, true, true);
  for (const f of info.referencedFiles) out.push({ specifier: f.fileName, how: "/// <reference path>" });
  // /// <reference types="node" /> names Node's types, not a file.
  for (const f of info.typeReferenceDirectives) if (f.fileName !== "node") out.push({ specifier: f.fileName, how: "/// <reference types>" });
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false, /\.[cm]?jsx?$/.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const literal = (n: ts.Node | undefined) => (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null);
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) out.push({ specifier: literal(node.moduleSpecifier), how: "import" });
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) out.push({ specifier: literal(node.moduleReference.expression), how: "import = require()" });
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) out.push({ specifier: literal(node.argument.literal), how: "import() type" });
    else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === "require";
      const isResolve = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "require" && callee.name.text === "resolve";
      const isGlob = ts.isPropertyAccessExpression(callee) && ts.isMetaProperty(unwrap(callee.expression)) && callee.name.text === "glob";
      if (isGlob) out.push({ specifier: null, how: GLOB });
      else if (isImport || isRequire || isResolve) out.push({ specifier: literal(node.arguments[0]), how: isImport ? "import(...)" : isRequire ? "require(...)" : "require.resolve(...)" });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

/** The problems TypeScript's reading finds in one file. Specifiers in
 *  `seen` were judged by esbuild already. */
function writtenProblems(z: Zones, file: string, seen: ReadonlySet<string>): string[] {
  const fromReal = realPath(file) ?? file;
  const out: string[] = [];
  for (const { specifier, how } of writtenImports(readFileSync(file, "utf8"), file)) {
    if (specifier === null) {
      out.push(how === GLOB ? `uses ${GLOB}, which reads files by a pattern no check can follow; import each file by name` : `uses ${how} with anything but literal text, which no check can follow`);
      continue;
    }
    if (seen.has(specifier)) continue;
    if (isAbsoluteSpecifier(specifier)) out.push(`imports "${specifier}", an absolute path; import relative to the file, from inside the fence`);
    else if (isRelative(specifier)) {
      const target = resolve(dirname(file), specifier);
      // A link is judged by where it really points; a path that is not a
      // file (an extension left out) by its real folder.
      const real = realPath(target) ?? join(realPath(dirname(target)) ?? dirname(target), target.slice(dirname(target).length + 1));
      const problem = targetProblem(z, fromReal, real);
      if (problem) out.push(`imports "${specifier}", ${problem}`);
    } else {
      const problem = bareProblem(z, fromReal, specifier);
      if (problem) out.push(`imports "${specifier}", ${problem}`);
      else {
        // A listed package installed as a link into the repository (a
        // workspace package) is judged by its folder.
        const folder = installedPackage(z, file, packageNameOf(specifier));
        if (folder === undefined && !isBuiltin(specifier)) out.push(`imports "${specifier}", ${UNRESOLVED}`);
        const reached = typeof folder === "string" ? targetProblem(z, fromReal, folder) : null;
        if (typeof folder === "string" && reached) out.push(`imports "${specifier}" (${slash(relative(z.root, folder))}), ${reached}`);
      }
    }
  }
  return out;
}

/** A package as Node finds it from a file: its real folder when that is in
 *  the repository but not in a node_modules folder (a workspace package),
 *  null when it is installed elsewhere, undefined when it is not found. */
function installedPackage(z: Zones, file: string, name: string): string | null | undefined {
  if (isBuiltin(name)) return null;
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", ...name.split("/"));
    if (existsSync(candidate)) {
      const real = realPath(candidate);
      return real !== null && inside(z.root, real) && !real.split(sep).includes("node_modules") ? real : null;
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/* ---------- what esbuild resolves ---------- */

type Notes = Map<string, string[]>;
const note = (map: Notes, file: string, message: string) => {
  const list = map.get(file) ?? [];
  if (!list.includes(message)) list.push(message);
  map.set(file, list);
};

/** Bundles every file, written nowhere, for its metafile. Bare imports
 *  are judged where they are written; a listed package that resolves into
 *  the repository outside node_modules is bundled, so the files it reaches
 *  are judged as any other. */
async function resolvedProblems(z: Zones, files: readonly string[]): Promise<{ problems: Notes; seen: Map<string, Set<string>> }> {
  const problems: Notes = new Map();
  const seen = new Map<string, Set<string>>();
  const saw = (file: string, specifier: string) => seen.set(file, (seen.get(file) ?? new Set<string>()).add(specifier));
  const modules = join(z.root, "node_modules");
  const kitDist = join(KIT_ROOT, "dist");
  const fence: Plugin = {
    name: "import-fence",
    setup(b) {
      b.onResolve({ filter: /.*/ }, async (args) => {
        if (args.kind === "entry-point" || (args.pluginData as { fence?: boolean } | undefined)?.fence || isRelative(args.path)) return undefined;
        const from = realPath(args.importer) ?? args.importer;
        saw(from, args.path);
        if (isAbsoluteSpecifier(args.path)) {
          note(problems, from, `imports "${args.path}", an absolute path; import relative to the file, from inside the fence`);
          return { path: args.path, external: true };
        }
        const problem = bareProblem(z, from, args.path);
        if (problem) note(problems, from, `imports "${args.path}", ${problem}`);
        if (problem || isBuiltin(args.path)) return { path: args.path, external: true };
        const found = await b.resolve(args.path, { kind: args.kind, importer: args.importer, resolveDir: args.resolveDir, pluginData: { fence: true } });
        const real = found.errors.length ? null : realPath(found.path);
        if (real === null && !found.external) {
          note(problems, from, `imports "${args.path}", ${UNRESOLVED}`);
          return { path: args.path, external: true };
        }
        // Into the repository, but not node_modules: a workspace package or a link.
        if (real !== null && inside(z.root, real) && !inside(modules, real) && !inside(kitDist, real)) return { path: real };
        return { path: args.path, external: true };
      });
    },
  };
  let meta: Metafile;
  try {
    const result = await build({
      absWorkingDir: z.root,
      entryPoints: [...files],
      outdir: join(z.root, ".import-fence"),
      bundle: true,
      write: false,
      metafile: true,
      format: "esm",
      platform: "node",
      target: "es2022",
      logLevel: "silent",
      // Keep every value import, used or not, so that each is resolved.
      tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
      plugins: [fence],
    });
    meta = result.metafile;
  } catch (error) {
    const errors = (error as { errors?: { text: string; location?: { file: string } | null }[] }).errors ?? [{ text: String(error) }];
    for (const e of errors) {
      const file = e.location?.file ? resolve(z.root, e.location.file) : z.root;
      note(problems, realPath(file) ?? file, `does not resolve with esbuild: ${e.text}`);
    }
    return { problems, seen };
  }
  for (const [input, { imports }] of Object.entries(meta.inputs)) {
    const path = resolve(z.root, input);
    const from = realPath(path) ?? path;
    for (const i of imports) {
      if (i.external || i.original === undefined) continue;
      saw(from, i.original);
      const target = realPath(resolve(z.root, i.path)) ?? resolve(z.root, i.path);
      if (inside(kitDist, target)) continue;
      const problem = targetProblem(z, from, target);
      if (problem) note(problems, from, `imports "${i.original}" (${inside(z.root, target) ? slash(relative(z.root, target)) : target}), ${problem}`);
    }
  }
  return { problems, seen };
}

/* ---------- the check ---------- */

/** Each import outside the fence from a product's folder and the contracts
 *  folder, whatever the fence setting: "pdf/myga/data.ts: imports ...". */
export async function fenceScan(repoRoot: string, productDir: string, layout: RepoLayout): Promise<string[]> {
  const z = zonesOf(repoRoot, productDir, layout);
  const files = [...new Set([...sourceFiles(productDir), ...(z.contracts === null ? [] : sourceFiles(z.contracts))].map((f) => realPath(f) ?? f))].sort();
  if (files.length === 0) return [];
  const { problems, seen } = await resolvedProblems(z, files);
  for (const file of files) for (const p of writtenProblems(z, file, seen.get(file) ?? new Set())) note(problems, file, p);
  const at = (file: string) => (inside(z.root, file) ? slash(relative(z.root, file)) : file);
  return [...problems.entries()].sort(([a], [b]) => (at(a) < at(b) ? -1 : 1)).flatMap(([file, list]) => list.map((m) => `${at(file)}: ${m}`));
}

/** The product's imports outside the fence; none while the fence is off. */
export async function importFenceProblems(repoRoot: string, productKey: string): Promise<string[]> {
  const layout = repoLayout(repoRoot);
  if (!layout.importFence) return [];
  return fenceScan(repoRoot, join(repoRoot, layout.productsFolder, productKey), layout);
}

/** The files esbuild bundled into logic.mjs from the repository that are
 *  outside the product's folder and the contracts folder. The kit's
 *  modules, and files outside the repository or in node_modules (which
 *  bundledFileProblems refuses on its own), are not this check's. Each
 *  file is given by its path from the root.
 *  `inputs` are the metafile's, relative to the real `repoRoot`. */
export function fencedBundleInputs(repoRoot: string, productDir: string, layout: RepoLayout, inputs: readonly string[]): string[] {
  const z = zonesOf(repoRoot, productDir, layout);
  const kitDist = join(KIT_ROOT, "dist");
  const modules = join(z.root, "node_modules");
  const out: string[] = [];
  for (const input of inputs) {
    const path = resolve(repoRoot, input);
    const real = realPath(path) ?? path;
    if (inside(kitDist, real) || !inside(z.root, real) || inside(modules, real) || inside(join(repoRoot, "node_modules"), path)) continue;
    if (inProduct(z, real) || inContracts(z, real)) continue;
    out.push(slash(relative(z.root, real)));
  }
  return out;
}
