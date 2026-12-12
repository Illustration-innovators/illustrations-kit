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
     there, so nothing a caller passes can choose the channel;
   - elsewhere, only --channel <name>. Without it, plain names. The current
     git branch is never read, so the same command gives the same names on
     every machine. */

/** A channel: a lower-case letter, then up to 15 lower-case letters or digits. */
export const CHANNEL_PATTERN = /^[a-z][a-z0-9]{0,15}$/;

/** The channels the portal registers (its KNOWN_RELEASE_CHANNELS). Adding
 *  one is a reviewed line here after the portal's. */
export const KNOWN_CHANNELS: readonly string[] = Object.freeze(["next"]);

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
 *  is malformed, "main" or unknown is refused. */
export function channelOfRef(ref: string): RefChannel {
  if (ref === `refs/heads/${MAIN_BRANCH}`) return { ref, channel: null, publishes: true };
  const prefix = `refs/heads/${PREVIEW_BRANCH_PREFIX}`;
  if (ref.startsWith(prefix)) {
    const problem = channelProblem(ref.slice(prefix.length));
    if (problem) throw new Error(`This run is for ${ref}. A preview branch is ${PREVIEW_BRANCH_PREFIX}<channel>, and ${problem}`);
    return { ref, channel: ref.slice(prefix.length), publishes: true };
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
}

/** The channel for a command: from GITHUB_REF in GitHub Actions, where
 *  --channel is refused; from --channel elsewhere (plain without it). */
export function commandChannel(flag: string | undefined, env: NodeJS.ProcessEnv = process.env): ChannelChoice {
  if (env.GITHUB_ACTIONS === "true") {
    if (flag !== undefined) {
      throw new Error("--channel is for local commands. In GitHub Actions the channel comes from the branch the run is on (GITHUB_REF): main builds plain names, preview/<channel> that channel's");
    }
    const ref = env.GITHUB_REF ?? "";
    if (!/^refs\/\S+$/.test(ref)) throw new Error("GITHUB_REF is not set to a ref");
    const found = channelOfRef(ref);
    const source = found.channel !== null ? `branch ${ref.slice("refs/heads/".length)}` : found.publishes ? "branch main" : `${ref}, which does not publish`;
    return { channel: found.channel, source, publishes: found.publishes };
  }
  if (flag === undefined) return { channel: null, source: "no --channel", publishes: true };
  return { channel: checkChannel(flag), source: `--channel ${flag}`, publishes: true };
}

/** One line naming the channel, for the commands' output. */
export function channelLine(choice: ChannelChoice): string {
  return choice.channel === null
    ? `Channel: none, plain names <clientKey>--<productKey> as main publishes (${choice.source})`
    : `Channel: ${choice.channel}, names <clientKey>--${choice.channel}--<productKey> (${choice.source})`;
}
