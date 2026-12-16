/* Release channels: which name a release is published under.

   main publishes every product under its plain definition key,
   <clientKey>--<productKey>, exactly as before channels existed. A preview
   branch, preview/<channel>, publishes the same products under
   <clientKey>--<channel>--<productKey>: the channel is written right after
   the client key, so the bucket's rule <clientKey>--<channel>--* covers
   exactly that channel's names. clientKey and productKey in release.json
   stay plain; only definitionKey (and with it the folder and the S3 prefix,
   definitions/<definitionKey>/<releaseId>/) carries the channel.
   contract.json, a hashed file, holds the whole definitionKey, so a channel
   build never has the release ID of a main build of the same source: the
   portal requires release IDs to be unique across all names.

   The Dev channel, dev, is the exception to "one channel, one branch": every
   other branch (not main, not preview/**) publishes a Dev build, named
   <clientKey>--dev--<productKey> whatever the branch. Which branch built it
   is in the release: a hashed file, BUILD_SOURCE_PATH, holds the branch's
   ref, so two branches with the same files give two release IDs and the
   same branch built again gives the same one; release.json's source object
   says it again (src/release.ts). The branch rule is devBranchProblem,
   the same text and test table as the portal's and the UI toolkit's.

   The grammar is the portal's (its shared release-names module): a channel
   is a lower-case letter, then up to 15 lower-case letters or digits, never
   "main". The portal registers only the channels it knows; the kit holds
   the same list and builds no other, so a channel is added in the portal
   first (docs/PUBLISHING.md, "Channels").

   Which channel a command uses:
   - in GitHub Actions, only the branch the run is on (GITHUB_REF):
     refs/heads/main gives plain names, refs/heads/preview/<channel> that
     channel's names, and a preview branch with an unknown or malformed
     channel is refused. Any other ref (a pull request, another branch, a
     tag) builds plain names and never publishes. --channel is refused
     there, so nothing a caller passes can choose the channel, with one
     exception: --channel dev, which the Dev workflow passes. It names no
     branch: the branch is still GITHUB_REF's, and it is refused on main, on
     a preview branch, on anything that is not a branch, and on a branch the
     Dev rule refuses;
   - elsewhere, only --channel <name>. Without it, plain names. The current
     git branch is never read, so the same command gives the same names on
     every machine; a local Dev build names its branch with --branch. */

/** A channel: a lower-case letter, then up to 15 lower-case letters or digits. */
export const CHANNEL_PATTERN = /^[a-z][a-z0-9]{0,15}$/;

/** The channels the portal registers (its KNOWN_RELEASE_CHANNELS). Adding
 *  one is a reviewed line here after the portal's. */
export const KNOWN_CHANNELS: readonly string[] = Object.freeze(["next", "dev"]);

/** The Dev channel: published from any branch but main and preview/**. */
export const DEV_CHANNEL = "dev";
/** The channels published from a preview branch, preview/<channel>: every
 *  known channel but Dev. */
export const PREVIEW_CHANNELS: readonly string[] = Object.freeze(KNOWN_CHANNELS.filter((c) => c !== DEV_CHANNEL));

/** The branch that publishes plain names. */
export const MAIN_BRANCH = "main";
/** A preview branch is this prefix and its channel: preview/next. */
export const PREVIEW_BRANCH_PREFIX = "preview/";
/** The push filter that runs the workflows on preview branches. */
export const PREVIEW_BRANCH_FILTER = "preview/**";

/** The GitHub environments the publish job runs in, by branch. Each one's
 *  deployment branches are limited by the repository's settings: main for
 *  the first, preview/* for the second. */
export const MAIN_ENVIRONMENT = "staging-candidates";
export const PREVIEW_ENVIRONMENT = "staging-preview-pdfs";
/** The repository variable holding the preview channels' publishing role. */
export const PREVIEW_ROLE_VARIABLE = "DEFINITION_PREVIEW_PUBLISH_ROLE_ARN";
/** The Dev channel's environment (its deployment branches: the patterns *
 *  and ** / *, branches only) and role variable. Without the variable, Dev
 *  publishing is skipped with a notice. */
export const DEV_ENVIRONMENT = "staging-dev";
export const DEV_ROLE_VARIABLE = "DEFINITION_DEV_PUBLISH_ROLE_ARN";

/* ---------- the Dev branch rule ---------- */

/** The characters a Dev branch name, and a Dev build's summary, may not
 *  hold: controls, format characters (bidirectional controls, zero-width
 *  characters), lone surrogates, and the line and paragraph separators. */
export const DEV_FORBIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const DEV_FORBIDDEN_ALL = new RegExp(DEV_FORBIDDEN.source, "gu");
/** The longest Dev branch name, in string length (UTF-16 code units). */
export const MAX_DEV_BRANCH_LENGTH = 200;

/** Text with every character DEV_FORBIDDEN refuses written as \u{hex}, for
 *  messages and logs. */
export const escapeRefused = (text: string): string => text.replace(DEV_FORBIDDEN_ALL, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

/** Why a ref cannot publish a Dev build, or null. The same rule as the
 *  portal's and the UI toolkit's: refs/heads/<branch>, the branch 1 to 200
 *  characters long, not main, not under preview/, and no character in
 *  DEV_FORBIDDEN. */
export function devBranchProblem(ref: string): string | null {
  const prefix = "refs/heads/";
  const branch = ref.startsWith(prefix) ? ref.slice(prefix.length) : ref;
  const refuse = (reason: string) => `Branch "${escapeRefused(branch)}" cannot publish a Dev build: ${reason}. Rename the branch and push again.`;
  if (!ref.startsWith(prefix)) return refuse("only a branch (refs/heads/<branch>) publishes a Dev build");
  if (branch.length < 1) return refuse("the name is empty");
  if (branch.length > MAX_DEV_BRANCH_LENGTH) return refuse(`the name is longer than ${MAX_DEV_BRANCH_LENGTH} characters`);
  if (branch === MAIN_BRANCH) return refuse("main publishes Live builds");
  if (branch.startsWith(PREVIEW_BRANCH_PREFIX)) return refuse("preview/ branches publish their own channel");
  if (DEV_FORBIDDEN.test(branch)) return refuse("the name holds a control, format, surrogate or line separator character");
  return null;
}

/** The ref, or an error saying why it cannot publish a Dev build. */
export function checkDevRef(ref: string): string {
  const problem = devBranchProblem(ref);
  if (problem) throw new Error(problem);
  return ref;
}

/** A Dev build's summary (its commit title): the characters DEV_FORBIDDEN
 *  refuses removed, so a title with one never fails a run. Line breaks,
 *  tabs and other controls became spaces before this (src/cli.ts). */
export const stripRefused = (text: string): string => text.replace(DEV_FORBIDDEN_ALL, "");

/* ---------- channels ---------- */

/** Why a name is not a channel the kit builds, or null. */
export function channelProblem(channel: string): string | null {
  if (!CHANNEL_PATTERN.test(channel)) {
    return `${JSON.stringify(channel)} is not a channel name: a lower-case letter, then up to 15 lower-case letters or digits`;
  }
  if (channel === MAIN_BRANCH) return `"main" is not a channel: main publishes plain names (<clientKey>--<productKey>)`;
  if (!KNOWN_CHANNELS.includes(channel)) {
    return `"${channel}" is not a known release channel (known: ${KNOWN_CHANNELS.join(", ")}). The portal must know a channel before the kit builds it (the kit's docs/PUBLISHING.md, "Channels")`;
  }
  return null;
}

/** The channel, or an error saying why it is not one. */
export function checkChannel(channel: string): string {
  const problem = channelProblem(channel);
  if (problem) throw new Error(problem);
  return channel;
}

/** A product's definition key: plain for null, else the channel's. */
export function definitionKeyFor(clientKey: string, productKey: string, channel: string | null = null): string {
  return channel === null ? `${clientKey}--${productKey}` : `${clientKey}--${checkChannel(channel)}--${productKey}`;
}

/** What a definition key says about its channel, given the release's plain
 *  client and product keys: the channel (null for a plain key), or why it
 *  is neither form. */
export function definitionKeyChannel(definitionKey: unknown, clientKey: unknown, productKey: unknown): { channel: string | null } | { problem: string } {
  const plain = `${String(clientKey)}--${String(productKey)}`;
  const neither = { problem: "definitionKey is not <clientKey>--<productKey> or <clientKey>--<channel>--<productKey>" };
  if (typeof definitionKey !== "string") return neither;
  if (definitionKey === plain) return { channel: null };
  const start = `${String(clientKey)}--`;
  const end = `--${String(productKey)}`;
  if (!definitionKey.startsWith(start) || !definitionKey.endsWith(end) || definitionKey.length <= start.length + end.length) return neither;
  const channel = definitionKey.slice(start.length, definitionKey.length - end.length);
  if (!CHANNEL_PATTERN.test(channel)) return neither;
  const problem = channelProblem(channel);
  return problem ? { problem: `definitionKey ${definitionKey}: ${problem}` } : { channel };
}

/** What a git ref means for publishing. */
export interface RefChannel {
  ref: string;
  /** The channel whose names it builds; null for plain names. */
  channel: string | null;
  /** True only for main and a preview branch of a known channel. */
  publishes: boolean;
}

/** The channel of a run's ref (GITHUB_REF). A preview branch whose channel
 *  is malformed, "main", unknown or the Dev channel is refused. Any other
 *  branch builds plain names here and does not publish: a Dev build is
 *  asked for with --channel dev (commandChannel). */
export function channelOfRef(ref: string): RefChannel {
  if (ref === `refs/heads/${MAIN_BRANCH}`) return { ref, channel: null, publishes: true };
  const prefix = `refs/heads/${PREVIEW_BRANCH_PREFIX}`;
  if (ref.startsWith(prefix)) {
    const channel = ref.slice(prefix.length);
    const problem =
      channel === DEV_CHANNEL
        ? `"${DEV_CHANNEL}" is the Dev channel, which every other branch publishes (not main, not ${PREVIEW_BRANCH_FILTER}); ${PREVIEW_BRANCH_PREFIX}${DEV_CHANNEL} publishes nothing`
        : channelProblem(channel);
    if (problem) throw new Error(`This run is for ${escapeRefused(ref)}. A preview branch is ${PREVIEW_BRANCH_PREFIX}<channel>, and ${problem}`);
    return { ref, channel, publishes: true };
  }
  return { ref, channel: null, publishes: false };
}

/** The channel a command builds or checks, and where it came from. */
export interface ChannelChoice {
  channel: string | null;
  /** For messages: why this channel. */
  source: string;
  /** Whether a publish may run (GitHub Actions: main or a preview branch;
   *  locally: true, the bucket's role decides). */
  publishes: boolean;
  /** Dev builds only: the branch's ref, refs/heads/<branch>. */
  ref?: string;
}

/** The branch of a Dev ref, refs/heads/<branch>. */
export const devBranchOf = (ref: string): string => ref.slice("refs/heads/".length);

/** The channel for a command: from GITHUB_REF in GitHub Actions, where
 *  --channel is refused but for --channel dev (the branch still
 *  GITHUB_REF's); from --channel elsewhere (plain without it), with
 *  --branch <name> for a Dev build. */
export function commandChannel(flag: string | undefined, env: NodeJS.ProcessEnv = process.env, branch?: string): ChannelChoice {
  if (branch !== undefined && flag !== DEV_CHANNEL) throw new Error(`--branch is only for a Dev build (--channel ${DEV_CHANNEL} --branch <name>)`);
  if (env.GITHUB_ACTIONS === "true") {
    if (flag === DEV_CHANNEL) {
      if (branch !== undefined) throw new Error("--branch is for local commands. In GitHub Actions a Dev build's branch is the one the run is on (GITHUB_REF)");
      const ref = checkDevRef(env.GITHUB_REF ?? "");
      return { channel: DEV_CHANNEL, source: `branch ${escapeRefused(devBranchOf(ref))}`, publishes: true, ref };
    }
    if (flag !== undefined) {
      throw new Error(`--channel is for local commands. In GitHub Actions the channel comes from the branch the run is on (GITHUB_REF): main builds plain names, preview/<channel> that channel's. The one exception is --channel ${DEV_CHANNEL}, which builds Dev names for the run's branch`);
    }
    const ref = env.GITHUB_REF ?? "";
    if (!/^refs\/\S+$/.test(ref)) throw new Error("GITHUB_REF is not set to a ref");
    const found = channelOfRef(ref);
    const source = found.channel !== null ? `branch ${ref.slice("refs/heads/".length)}` : found.publishes ? "branch main" : `${escapeRefused(ref)}, which does not publish`;
    return { channel: found.channel, source, publishes: found.publishes };
  }
  if (flag === undefined) return { channel: null, source: "no --channel", publishes: true };
  if (flag === DEV_CHANNEL) {
    if (branch === undefined) throw new Error(`A local Dev build names its branch: --channel ${DEV_CHANNEL} --branch <name> (the current git branch is never read)`);
    const ref = checkDevRef(`refs/heads/${branch}`);
    return { channel: DEV_CHANNEL, source: `--channel ${DEV_CHANNEL} --branch ${escapeRefused(branch)}`, publishes: true, ref };
  }
  return { channel: checkChannel(flag), source: `--channel ${flag}`, publishes: true };
}

/** One line naming the channel, for the commands' output. */
export function channelLine(choice: ChannelChoice): string {
  if (choice.channel === DEV_CHANNEL && choice.ref !== undefined) {
    return `Channel: ${DEV_CHANNEL}, names <clientKey>--${DEV_CHANNEL}--<productKey> for branch ${escapeRefused(devBranchOf(choice.ref))} (${choice.source})`;
  }
  return choice.channel === null
    ? `Channel: none, plain names <clientKey>--<productKey> as main publishes (${choice.source})`
    : `Channel: ${choice.channel}, names <clientKey>--${choice.channel}--<productKey> (${choice.source})`;
}

/** Markdown text that shows exactly `text`: every ASCII punctuation
 *  character escaped with a backslash (so nothing in a branch name becomes
 *  a link, emphasis or HTML), and refused characters as \u{hex}. */
export const markdownText = (text: string): string => escapeRefused(text).replace(/[!-/:-@[-`{-~]/g, (c) => `\\${c}`);
