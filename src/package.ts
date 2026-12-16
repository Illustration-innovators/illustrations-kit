/* The installed kit itself: its folder, version and dependency pins, and
   the names of the reusable workflows client repositories call. This is
   the only file that looks at where the kit is installed, and only for the
   kit's own files. The project (the client's repository) is never found
   from here: every function takes its root (src/root.ts). */

import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The kit's own folder, as a real path: src/ and dist/ are both one level
 *  below it. */
export const KIT_ROOT = realpathSync.native(resolve(dirname(fileURLToPath(import.meta.url)), ".."));

const pkg = JSON.parse(readFileSync(join(KIT_ROOT, "package.json"), "utf8")) as { name: string; version: string; dependencies: Record<string, string> };

export const KIT_NAME = pkg.name;
export const KIT_VERSION = pkg.version;

/** The esbuild version the kit pins. It decides bytes of logic.mjs, so the
 *  build refuses any other (src/bundle.ts). */
export const ESBUILD_VERSION = pkg.dependencies.esbuild!;

/** An exact version, as package.json must pin the kit and `upgrade` takes. */
export const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** The kit's lib/review.typ, which every reviewed document carries an exact
 *  copy of. */
export const REVIEW_TYP = join(KIT_ROOT, "typst", "review.typ");

/** Every reusable workflow of the kit, without its @ref. */
export const KIT_WORKFLOW_PREFIX = "Illustration-innovators/illustrations-kit/.github/workflows/";
export const CLIENT_CI_WORKFLOW = `${KIT_WORKFLOW_PREFIX}client-ci.yml`;
export const PUBLISH_WORKFLOW = `${KIT_WORKFLOW_PREFIX}publish-release.yml`;
/** The Dev channel's: every other branch's push (src/channels.ts). */
export const DEV_PUBLISH_WORKFLOW = `${KIT_WORKFLOW_PREFIX}publish-dev.yml`;

/** The ref a client repository calls the workflows at: the installed
 *  version's tag. */
export const workflowRef = (version: string = KIT_VERSION) => `v${version}`;
