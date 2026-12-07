/* Builds dist/: each src/<name>.ts as <name>.js (esbuild, one file at a
   time) and <name>.d.ts (tsc).

   The JavaScript is esbuild's, not tsc's: num.js and design.js are bundled
   into every product's logic.mjs by the same esbuild, and only its own
   output comes through that unchanged. tsc breaks lines differently, and
   every product's release ID would change (AGENTS.md, "Byte stability"). */

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "src");
const dist = join(root, "dist");

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);

for (const name of readdirSync(src).filter((f) => f.endsWith(".ts"))) {
  const { code } = transformSync(readFileSync(join(src, name), "utf8"), {
    loader: "ts",
    format: "esm",
    target: "es2022",
    charset: "utf8",
    sourcefile: name,
    tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
  });
  // esbuild keeps a relative import's ".ts"; the built file's is ".js".
  const js = code.replace(/^((?:import|export) (?:[^"]* from )?|.*\bimport\()"(\.\/[a-z-]+)\.ts"/gm, '$1"$2.js"');
  writeFileSync(join(dist, name.replace(/\.ts$/, ".js")), js);
}

const tsc = createRequire(import.meta.url).resolve("typescript/lib/tsc.js");
execFileSync(process.execPath, [tsc, "-p", join(root, "tsconfig.build.json")], { stdio: "inherit" });
