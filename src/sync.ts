/* Keeps a client repository in step with its installed kit:
   - every reference to one of the kit's reusable workflows is at the
     installed version's tag (client-ci.yml@v<version>);
   - the shared section of AGENTS.md is the installed kit's
     docs/AGENTS_SHARED.md.
   `illustrations sync` rewrites both; `--strict` only checks. */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KIT_NAME, KIT_ROOT, KIT_VERSION, KIT_WORKFLOW_PREFIX, workflowRef } from "./package.ts";

export const SHARED_START = "<!-- illustrations-kit:shared:start -->";
export const SHARED_END = "<!-- illustrations-kit:shared:end -->";

const WORKFLOW_REF = new RegExp(`(${KIT_WORKFLOW_PREFIX.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}[a-z0-9-]+\\.ya?ml)@([^\\s'"#]+)`, "g");

/** The generated section, markers included. */
export function sharedSection(): string {
  const body = readFileSync(join(KIT_ROOT, "docs", "AGENTS_SHARED.md"), "utf8").trim();
  return `${SHARED_START}\n<!-- Generated from ${KIT_NAME} ${KIT_VERSION}. Do not edit it here: npx --no-install illustrations sync rewrites it. -->\n\n${body}\n\n${SHARED_END}`;
}

export interface SyncResult {
  /** What is out of step and was not rewritten. */
  problems: string[];
  /** What was rewritten. */
  changes: string[];
}

/** Compares the repository with the installed kit and, with `write`,
 *  rewrites what differs. */
export function syncRepository(repoRoot: string, write: boolean): SyncResult {
  const problems: string[] = [];
  const changes: string[] = [];
  const wanted = workflowRef();

  const dir = join(repoRoot, ".github", "workflows");
  for (const name of existsSync(dir) ? readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort() : []) {
    const file = `.github/workflows/${name}`;
    const text = readFileSync(join(dir, name), "utf8");
    const stale = [...text.matchAll(WORKFLOW_REF)].filter((m) => m[2] !== wanted);
    if (stale.length === 0) continue;
    if (!write) {
      for (const m of stale) problems.push(`${file}: ${m[1]!.slice(KIT_WORKFLOW_PREFIX.length)} is at @${m[2]}, the installed kit is ${KIT_VERSION} (@${wanted})`);
      continue;
    }
    writeFileSync(join(dir, name), text.replace(WORKFLOW_REF, (_all, workflow: string) => `${workflow}@${wanted}`));
    changes.push(`${file}: the kit's workflows are now at @${wanted}`);
  }

  const agents = join(repoRoot, "AGENTS.md");
  if (!existsSync(agents)) {
    problems.push("AGENTS.md does not exist; write one for this repository, then run npx --no-install illustrations sync to add the kit's shared section");
    return { problems, changes };
  }
  const text = readFileSync(agents, "utf8");
  const section = sharedSection();
  const starts = text.split(SHARED_START).length - 1;
  const ends = text.split(SHARED_END).length - 1;
  const start = text.indexOf(SHARED_START);
  const end = text.indexOf(SHARED_END);
  if (starts === 0 && ends === 0) {
    if (write) {
      writeFileSync(agents, `${text.trimEnd()}\n\n${section}\n`);
      changes.push("AGENTS.md: added the kit's shared section");
    } else problems.push("AGENTS.md has no shared section from the kit");
  } else if (starts !== 1 || ends !== 1 || end < start) {
    problems.push(`AGENTS.md must have ${SHARED_START} and ${SHARED_END} once each, in that order`);
  } else if (text.slice(start, end + SHARED_END.length) !== section) {
    if (write) {
      writeFileSync(agents, text.slice(0, start) + section + text.slice(end + SHARED_END.length));
      changes.push("AGENTS.md: updated the kit's shared section");
    } else problems.push(`AGENTS.md's shared section is not the one of kit ${KIT_VERSION}`);
  }
  return { problems, changes };
}
