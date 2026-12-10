/* The PDF trace map: which page data each labelled element prints
   (docs/FORMAT.md, "review.json", `trace`).

   The portal's PDF trace re-renders a logged call and lets an admin click
   an element (lib/review.typ review-el / review-area) to see where its
   values came from. Every number in a model already says where it came
   from (src/num.ts: output, request, constant, derivation); what the
   portal cannot know is which model values an element prints. A product
   says so with trace rules, data in review.ts:

     { element: "guaranteed.ledger.row.{label}",
       model: ["ledger[label={label}].year", "ledger[label={label}].guaranteed"] }

   - `element` is an element ID pattern: segments joined by ".", each a
     literal segment, "*" (any one segment), "{name}" (any one segment,
     captured), or a final "**" (one or more segments).
   - `model` lists paths into the model: keys joined by ".", each key
     optionally followed by [n] (an index), [*] (every item) or
     [key=value] (the items whose `key`, as text or as review-key of that
     text, equals value). "{name}" in a path is the captured segment.
   - A path that reaches a Num gives that Num; one that reaches an object
     or a list gives every Num under it, in order; one that reaches text
     (or a bare number or boolean) gives that text, described by the
     rule's `kind`, `ref` and `note` when set.
   - The first rule whose pattern matches an element applies to it. An
     element no rule matches is template text.

   Pure, and implemented twice: here, for the build's checks, and in the
   portal (packages/db/src/design-review/trace.ts), which resolves rules
   against a logged model. Both run the shared vectors
   (tests/trace-vectors.json), so they must agree exactly. Never bundled
   into logic.mjs. */

/** Where a traced value came from. The first four are Num source kinds;
 *  "text" is page data with no source of its own. */
export const TRACE_KINDS = ["output", "request", "constant", "derivation", "text"] as const;
export type TraceKind = (typeof TRACE_KINDS)[number];

export interface TraceRule {
  /** An element ID pattern. */
  element: string;
  /** Model paths the element prints, at least one. */
  model: string[];
  /** How to describe text the paths reach (not Nums): default "text". */
  kind?: TraceKind;
  /** For text: the request field, output reference or rule it comes from. */
  ref?: string;
  /** A short note shown with the element. */
  note?: string;
}

/** One value an element prints. */
export interface TraceEntry {
  /** The value's model path, e.g. "ledger[3].guaranteed.contractValue". */
  path: string;
  kind: TraceKind;
  /** The Num's source ref, or the rule's ref for text; null when none. */
  ref: string | null;
  /** The Num's value, or the text itself. */
  value: number | string | boolean | null;
  /** What the page prints: the Num's display, or the text. */
  display: string;
}

export interface ElementTrace {
  id: string;
  /** The index of the rule that applies, or null (template text). */
  rule: number | null;
  note: string | null;
  entries: TraceEntry[];
}

export const TRACE_LIMITS = {
  rules: 500,
  pathsPerRule: 50,
  textMax: 2000,
  patternMax: 300,
  /** Entries one element may resolve to; more are cut off. */
  entriesPerElement: 200,
} as const;

const SEGMENT = /^(?:[a-z0-9-]+|\*|\*\*|\{[a-z][A-Za-z0-9]*\})$/;
const PATH_KEY = /^[A-Za-z_$][A-Za-z0-9_$-]*$/;
const CAPTURE = /\{([a-z][A-Za-z0-9]*)\}/g;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** review-key in lib/review.typ: lower case, every run of other characters
 *  a hyphen, no hyphen at either end. */
export function reviewKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/** A Num (src/num.ts): exactly value, display and source {kind, ref}. */
function isNum(value: unknown): value is { value: number | null; display: string; source: { kind: string; ref: string } } {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value).sort();
  if (keys.join(",") !== "display,source,value") return false;
  const source = value.source;
  return isPlainObject(source) && typeof source.kind === "string" && typeof source.ref === "string" && typeof value.display === "string";
}

/** The captures of an element ID for a pattern, or null when it does not
 *  match. */
export function matchElement(pattern: string, id: string): Record<string, string> | null {
  const want = pattern.split(".");
  const have = id.split(".");
  const captures: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const w = want[i]!;
    if (w === "**") return i === want.length - 1 && have.length > i ? captures : null;
    const h = have[i];
    if (h === undefined) return null;
    if (w === "*") continue;
    const capture = /^\{(.+)\}$/.exec(w);
    if (capture) {
      captures[capture[1]!] = h;
      continue;
    }
    if (w !== h) return null;
  }
  return have.length === want.length ? captures : null;
}

type Step = { key: string; selectors: Selector[] };
type Selector = { kind: "index"; index: number } | { kind: "all" } | { kind: "where"; key: string; value: string };

/** Parses a model path; throws on a malformed one. */
export function parsePath(path: string): Step[] {
  const steps: Step[] = [];
  let rest = path;
  while (rest.length > 0) {
    const key = /^[^.[\]]+/.exec(rest)?.[0];
    if (!key || !PATH_KEY.test(key)) throw new Error(`model path ${JSON.stringify(path)}: expected a key at ${JSON.stringify(rest)}`);
    rest = rest.slice(key.length);
    const selectors: Selector[] = [];
    while (rest.startsWith("[")) {
      const end = rest.indexOf("]");
      if (end < 0) throw new Error(`model path ${JSON.stringify(path)}: unclosed [`);
      const inner = rest.slice(1, end);
      rest = rest.slice(end + 1);
      if (inner === "*") selectors.push({ kind: "all" });
      else if (/^(0|[1-9][0-9]{0,5})$/.test(inner)) selectors.push({ kind: "index", index: Number(inner) });
      else {
        const eq = inner.indexOf("=");
        const k = inner.slice(0, eq);
        const v = inner.slice(eq + 1);
        if (eq <= 0 || !PATH_KEY.test(k) || v.length === 0 || /[[\]]/.test(v)) throw new Error(`model path ${JSON.stringify(path)}: [${inner}] must be [n], [*] or [key=value]`);
        selectors.push({ kind: "where", key: k, value: v });
      }
    }
    steps.push({ key, selectors });
    if (rest.startsWith(".")) {
      rest = rest.slice(1);
      if (rest.length === 0) throw new Error(`model path ${JSON.stringify(path)}: ends with "."`);
    } else if (rest.length > 0) throw new Error(`model path ${JSON.stringify(path)}: unexpected ${JSON.stringify(rest)}`);
  }
  if (steps.length === 0) throw new Error("model path is empty");
  return steps;
}

function substitute(text: string, captures: Record<string, string>): string {
  return text.replace(CAPTURE, (_, name: string) => captures[name] ?? `{${name}}`);
}

/** Every [path, value] a path reaches in the model. */
export function resolvePath(model: unknown, path: string, captures: Record<string, string> = {}): [string, unknown][] {
  let at: [string, unknown][] = [["", model]];
  for (const step of parsePath(substitute(path, captures))) {
    const next: [string, unknown][] = [];
    for (const [p, v] of at) {
      if (!isPlainObject(v) || !Object.hasOwn(v, step.key)) continue;
      let items: [string, unknown][] = [[p ? `${p}.${step.key}` : step.key, v[step.key]]];
      for (const s of step.selectors) {
        const out: [string, unknown][] = [];
        for (const [ip, iv] of items) {
          if (!Array.isArray(iv)) continue;
          if (s.kind === "index") {
            if (s.index < iv.length) out.push([`${ip}[${s.index}]`, iv[s.index]]);
          } else {
            iv.forEach((item, i) => {
              if (s.kind === "all") return void out.push([`${ip}[${i}]`, item]);
              if (!isPlainObject(item) || !Object.hasOwn(item, s.key)) return;
              const field = item[s.key];
              if (typeof field !== "string" && typeof field !== "number" && typeof field !== "boolean") return;
              const text = String(field);
              if (text === s.value || reviewKey(text) === s.value) out.push([`${ip}[${i}]`, item]);
            });
          }
        }
        items = out;
      }
      next.push(...items);
    }
    at = next;
  }
  return at;
}

function entriesOf(path: string, value: unknown, rule: TraceRule, out: TraceEntry[]): void {
  if (out.length >= TRACE_LIMITS.entriesPerElement) return;
  if (isNum(value)) {
    const kind = (TRACE_KINDS as readonly string[]).includes(value.source.kind) ? (value.source.kind as TraceKind) : "text";
    out.push({ path, kind, ref: value.source.ref, value: value.value, display: value.display });
    return;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    out.push({ path, kind: rule.kind ?? "text", ref: rule.ref ?? null, value, display: String(value) });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      if (isNum(item) || isPlainObject(item) || Array.isArray(item)) entriesOf(`${path}[${i}]`, item, rule, out);
    });
    return;
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (isNum(v) || isPlainObject(v) || Array.isArray(v)) entriesOf(`${path}.${k}`, v, rule, out);
    }
  }
}

/** The trace of each element ID, in the order given. */
export function traceElements(rules: readonly TraceRule[], elementIds: readonly string[], model: unknown): ElementTrace[] {
  return elementIds.map((id) => {
    for (let r = 0; r < rules.length; r++) {
      const rule = rules[r]!;
      const captures = matchElement(rule.element, id);
      if (!captures) continue;
      const entries: TraceEntry[] = [];
      const seen = new Set<string>();
      for (const path of rule.model) {
        for (const [p, v] of resolvePath(model, path, captures)) {
          const found: TraceEntry[] = [];
          entriesOf(p, v, rule, found);
          for (const e of found) {
            if (seen.has(e.path) || entries.length >= TRACE_LIMITS.entriesPerElement) continue;
            seen.add(e.path);
            entries.push(e);
          }
        }
      }
      return { id, rule: r, note: rule.note ?? null, entries };
    }
    return { id, rule: null, note: null, entries: [] };
  });
}

/** Every problem with a list of trace rules. Empty when it can be written
 *  to review.json. */
export function traceProblems(rules: unknown): string[] {
  const out: string[] = [];
  if (!Array.isArray(rules)) return ["review.trace must be a list"];
  if (rules.length > TRACE_LIMITS.rules) out.push(`review.trace has ${rules.length} rules; at most ${TRACE_LIMITS.rules}`);
  rules.forEach((rule, i) => {
    const where = `review.trace[${i}]`;
    if (!isPlainObject(rule)) return void out.push(`${where} must be an object`);
    for (const key of Object.keys(rule)) {
      if (!["element", "model", "kind", "ref", "note"].includes(key)) out.push(`${where} has an unknown key ${JSON.stringify(key)}`);
    }
    const captured = new Set<string>();
    if (typeof rule.element !== "string" || rule.element.length === 0 || rule.element.length > TRACE_LIMITS.patternMax) {
      out.push(`${where}.element must be text of 1 to ${TRACE_LIMITS.patternMax} characters`);
    } else {
      const segments = rule.element.split(".");
      segments.forEach((s, n) => {
        if (!SEGMENT.test(s)) out.push(`${where}.element ${JSON.stringify(rule.element)}: segment ${JSON.stringify(s)} must be lower-case [a-z0-9-], "*", "{name}" or a final "**"`);
        if (s === "**" && n !== segments.length - 1) out.push(`${where}.element ${JSON.stringify(rule.element)}: "**" must be the last segment`);
        const capture = /^\{(.+)\}$/.exec(s)?.[1];
        if (capture) {
          if (captured.has(capture)) out.push(`${where}.element ${JSON.stringify(rule.element)} captures {${capture}} twice`);
          captured.add(capture);
        }
      });
    }
    if (!Array.isArray(rule.model) || rule.model.length === 0 || rule.model.length > TRACE_LIMITS.pathsPerRule) {
      out.push(`${where}.model must be a list of 1 to ${TRACE_LIMITS.pathsPerRule} model paths`);
    } else {
      rule.model.forEach((path, n) => {
        if (typeof path !== "string" || path.length === 0 || path.length > TRACE_LIMITS.patternMax) return void out.push(`${where}.model[${n}] must be text of 1 to ${TRACE_LIMITS.patternMax} characters`);
        for (const [, name] of path.matchAll(CAPTURE)) {
          if (!captured.has(name!)) out.push(`${where}.model[${n}] uses {${name}}, which the element pattern does not capture`);
        }
        try {
          parsePath(path.replace(CAPTURE, "x"));
        } catch (error) {
          out.push(`${where}.model[${n}]: ${(error as Error).message}`);
        }
      });
    }
    if (rule.kind !== undefined && !(TRACE_KINDS as readonly unknown[]).includes(rule.kind)) out.push(`${where}.kind must be one of ${TRACE_KINDS.join(", ")}`);
    for (const key of ["ref", "note"] as const) {
      const v = rule[key];
      if (v !== undefined && (typeof v !== "string" || v.length === 0 || v.length > TRACE_LIMITS.textMax || v.trim() !== v)) {
        out.push(`${where}.${key} must be text of 1 to ${TRACE_LIMITS.textMax} characters with no space at either end`);
      }
    }
  });
  return out;
}

/** For the build's check: over a set of renders (each its element IDs and
 *  model), the rules that never apply to an element, the rules that apply
 *  but never reach a value, and the element IDs no rule matches. */
export function traceCoverage(rules: readonly TraceRule[], renders: readonly { elementIds: readonly string[]; model: unknown }[]): {
  unusedRules: number[];
  emptyRules: number[];
  unmapped: string[];
} {
  const applied = new Set<number>();
  const reached = new Set<number>();
  const unmapped = new Set<string>();
  for (const render of renders) {
    for (const t of traceElements(rules, render.elementIds, render.model)) {
      if (t.rule === null) unmapped.add(t.id);
      else {
        applied.add(t.rule);
        if (t.entries.length > 0) reached.add(t.rule);
      }
    }
  }
  return {
    unusedRules: rules.map((_, i) => i).filter((i) => !applied.has(i)),
    emptyRules: rules.map((_, i) => i).filter((i) => applied.has(i) && !reached.has(i)),
    unmapped: [...unmapped].sort(),
  };
}
