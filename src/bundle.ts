/* What may go into a product's logic.mjs besides the product's own files,
   and how the kit's part is labelled there. Used by bundleLogic
   (src/release.ts).

   Only two of the kit's modules may enter logic.mjs: num and design, with
   whatever they import themselves. Any other kit module, anything else
   under a node_modules folder and anything outside the repository is
   refused: logic.mjs must hold only this commit's files and the pinned
   kit's.

   esbuild writes each module's path, from the repository root, as a comment
   in the bundle, and logic.mjs is hashed into the release ID. The kit's
   path depends on where npm put it (the project's node_modules, a parent
   folder's, a linked checkout), so the build replaces it with
   "// kit/<name>.ts". A kit module is recognised by the real path of the
   running kit's own dist/ folder, never by the look of its path. */

import { realpathSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type { Metafile, Plugin } from "esbuild";
import { KIT_NAME, KIT_ROOT } from "./package.ts";

/** The kit modules mapping code may import values from. */
export const MAPPING_MODULES: readonly string[] = ["num", "design"];

const ALLOWED = MAPPING_MODULES.map((m) => `${KIT_NAME}/${m}`).join(" and ");

/** Refuses an import of any other kit entry where it is written, with its
 *  file and line. `types` holds no code: an import of it adds nothing. (A
 *  path that reaches into the kit's folder is caught by bundledFileProblems.) */
export const kitImports: Plugin = {
  name: "kit-imports",
  setup(build) {
    build.onResolve({ filter: new RegExp(`^${KIT_NAME}(/|$)`) }, ({ path }) =>
      [...MAPPING_MODULES, "types"].includes(path.slice(KIT_NAME.length + 1))
        ? undefined
        : { errors: [{ text: `mapping code may import only ${ALLOWED} from the kit (and types, with import type), not ${path}` }] },
    );
  },
};

function realPath(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

const inside = (dir: string, path: string) => path.startsWith(dir + sep);

/** The bundle's inputs that are modules of the running kit (a file of its
 *  dist/ folder), with each module's name: "num". */
export function kitModulesIn(repoRoot: string, meta: Metafile): Map<string, string> {
  const dist = join(KIT_ROOT, "dist");
  const out = new Map<string, string>();
  for (const input of Object.keys(meta.inputs)) {
    const real = realPath(resolve(repoRoot, input));
    if (real !== null && inside(dist, real)) out.set(input, relative(dist, real).split(sep).join("/").replace(/\.js$/, ""));
  }
  return out;
}

const bytesInOutput = (meta: Metafile, input: string) => Object.values(meta.outputs).reduce((n, o) => n + (o.inputs[input]?.bytesInOutput ?? 0), 0);

/** The bundled files that may not be there. `repoRoot` is a real path. */
export function bundledFileProblems(repoRoot: string, meta: Metafile): string[] {
  const kit = kitModulesIn(repoRoot, meta);
  // num and design, and everything they import.
  const allowed = new Set([...kit].filter(([, name]) => MAPPING_MODULES.includes(name)).map(([input]) => input));
  for (const input of allowed) for (const i of meta.inputs[input]!.imports) if (Object.hasOwn(meta.inputs, i.path)) allowed.add(i.path);
  const out: string[] = [];
  for (const input of Object.keys(meta.inputs)) {
    const name = kit.get(input);
    if (allowed.has(input) && name !== undefined) continue;
    if (name === "types" && bytesInOutput(meta, input) === 0) continue;
    const by = Object.keys(meta.inputs).find((f) => meta.inputs[f]!.imports.some((i) => i.path === input));
    const from = by ? ` (imported by ${by})` : "";
    const real = realPath(resolve(repoRoot, input));
    const path = real === null ? input : relative(repoRoot, real).split(sep).join("/");
    if (name !== undefined) out.push(`${KIT_NAME}'s ${name}${from}: mapping code may use only ${ALLOWED}`);
    else if (path.includes(`node_modules/${KIT_NAME}/`)) out.push(`${path}${from}: a different copy of the kit from the one running (${KIT_ROOT}); run the repository's own with npx --no-install illustrations`);
    else if (path.split("/").includes("node_modules")) out.push(`${path}${from}: mapping code may not use an npm package`);
    else if (real === null || !inside(repoRoot, real)) out.push(`${path}${from}: is not a file of this repository`);
  }
  return out;
}

/** The bundle with the kit's modules labelled "// kit/<name>.ts", wherever
 *  the kit is installed. Fails rather than guess when a module's comment is
 *  not there exactly once, or when the kit's path is anywhere else in the
 *  bundle: esbuild writes it as text too for a module reached by import()
 *  or require(), and the release ID would then depend on it. */
export function labelKitModules(repoRoot: string, code: string, meta: Metafile): string {
  const lines = code.split("\n");
  const kit = kitModulesIn(repoRoot, meta);
  for (const [input, name] of kit) {
    if (bytesInOutput(meta, input) === 0) continue;
    const at = lines.flatMap((line, i) => (line === `// ${input}` ? [i] : []));
    if (at.length !== 1) throw new Error(`logic.mjs has the comment "// ${input}" ${at.length} times; the build needs it once, to label the kit's ${name}`);
    lines[at[0]!] = `// kit/${name}.ts`;
  }
  const labelled = lines.join("\n");
  for (const [input, name] of kit) {
    // As written, and as a JavaScript text would hold it.
    if ([input, JSON.stringify(input).slice(1, -1)].some((path) => labelled.includes(path))) {
      throw new Error(`logic.mjs holds the path of the kit's ${name} (${input}), so its release ID would depend on where the kit is installed. Mapping code must use import statements only, not import() or require().`);
    }
  }
  return labelled;
}
