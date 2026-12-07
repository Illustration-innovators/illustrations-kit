/* Numbers in a model, and the text they print as.

   Every number in a model is a Num: its value, the text to print (rounded
   once, here), and where the value came from. The four kinds of source are
   fixed by the release format (docs/FORMAT.md):

   - output:     a workbook output, "Ledger[3].Contract Value"
   - request:    a field of the caller's request, "Premium"
   - constant:   a value the release declares in release.json "constants"
   - derivation: a rule the release declares in release.json "derivations"

   This file is bundled into every product's logic.mjs, so it may not read
   the clock, the network or files, and it does not use Intl (its output
   depends on the ICU data of the Node build). Its code, and the comments
   inside `format`, are bytes of every release: changing either changes
   every product's release ID (AGENTS.md, "Byte stability"). */

export type SourceKind = "output" | "request" | "constant" | "derivation";

export interface Source {
  kind: SourceKind;
  ref: string;
}

export interface Num {
  value: number;
  display: string;
  source: Source;
}

/** Turns a value into the text that prints. Rounds at most once. */
export type Format = (value: number) => string;

/* ---------- rounding and grouping ---------- */

/** `value` rounded to `decimals` places, half away from zero, as text without
 *  a sign, plus whether the rounded value is negative. toFixed works on the
 *  exact binary value and rounds a tie up, which is away from zero for the
 *  absolute value. */
function roundedText(value: number, decimals: number): { negative: boolean; text: string } {
  if (!Number.isFinite(value)) throw new RangeError(`Cannot format a value that is not a finite number: ${String(value)}`);
  if (Math.abs(value) >= 1e21) throw new RangeError(`Cannot format a value this large: ${String(value)}`);
  const text = Math.abs(value).toFixed(decimals);
  const negative = value < 0 && /[1-9]/.test(text);
  return { negative, text };
}

/** "1234567.89" -> "1,234,567.89" */
function group(text: string): string {
  const [whole = "", fraction] = text.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fraction === undefined ? grouped : `${grouped}.${fraction}`;
}

/** Drops trailing zeros after the point, and the point when nothing is left. */
function trimZeros(text: string): string {
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

/* ---------- formats ---------- */

export const format = {
  /** "$1,234" (rounded to whole dollars), "-$1,234" */
  wholeDollars: ((v) => {
    const r = roundedText(v, 0);
    return `${r.negative ? "-" : ""}$${group(r.text)}`;
  }) as Format,

  /** "$1,234.57", "-$1,234.57" */
  dollarsAndCents: ((v) => {
    const r = roundedText(v, 2);
    return `${r.negative ? "-" : ""}$${group(r.text)}`;
  }) as Format,

  /** "1,234" (rounded to a whole number), "-1,234" */
  wholeNumber: ((v) => {
    const r = roundedText(v, 0);
    return `${r.negative ? "-" : ""}${group(r.text)}`;
  }) as Format,

  /** A fraction as a percent to two decimals: 0.0585 -> "5.85%" */
  percent2: ((v) => {
    const r = roundedText(v * 100, 2);
    return `${r.negative ? "-" : ""}${r.text}%`;
  }) as Format,

  /** A fraction as a whole percent: 0.1 -> "10%" */
  percentWhole: ((v) => {
    const r = roundedText(v * 100, 0);
    return `${r.negative ? "-" : ""}${r.text}%`;
  }) as Format,

  /** A fraction as a percent to at most two decimals, trailing zeros dropped:
   *  0.01 -> "1%", 0.0125 -> "1.25%" */
  percentUpTo2: ((v) => {
    const r = roundedText(v * 100, 2);
    return `${r.negative ? "-" : ""}${trimZeros(r.text)}%`;
  }) as Format,
} as const;

/** "yyyy-mm-dd" -> "mm/dd/yyyy". Any other text is returned unchanged. */
export function usDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : iso;
}

/* ---------- builders ---------- */

function make(kind: SourceKind, ref: string, value: number, fmt: Format): Num {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RangeError(`${kind} "${ref}" is not a finite number: ${JSON.stringify(value)}`);
  }
  if (typeof ref !== "string" || ref.length === 0) throw new RangeError(`A ${kind} source needs a name`);
  // -0 prints as "0" and serialises as 0; store it as 0 so the two agree.
  const v = Object.is(value, -0) ? 0 : value;
  return { value: v, display: fmt(v), source: { kind, ref } };
}

/** An output reference: the output's name, optionally followed by a path. */
export type OutputRef<O extends string> = O | `${O}[${number}]${string}` | `${O}.${string}`;

/**
 * Builders typed to one product's declared names, so that an undeclared
 * output, request field, constant or derivation does not compile. The
 * release build and the tests check the same thing again on the result.
 */
export interface NumBuilders<O extends string, R extends string, C extends string, D extends string> {
  output(value: number, ref: OutputRef<O>, fmt: Format): Num;
  request(value: number, field: R, fmt: Format): Num;
  constant(value: number, name: C, fmt: Format): Num;
  derivation(value: number, name: D, fmt: Format): Num;
}

export function numBuilders<O extends string, R extends string, C extends string, D extends string>(): NumBuilders<O, R, C, D> {
  return {
    output: (value, ref, fmt) => make("output", ref, value, fmt),
    request: (value, field, fmt) => make("request", field, value, fmt),
    constant: (value, name, fmt) => make("constant", name, value, fmt),
    derivation: (value, name, fmt) => make("derivation", name, value, fmt),
  };
}

/* ---------- design mode ---------- */

/** What a blanked number prints in design mode: an em dash (U+2014). Every
 *  product that opts in to design mode must have it in its fonts. */
export const BLANK_DISPLAY = "—";

/** A number left blank in design mode (docs/FORMAT.md, "Design mode"): the
 *  value 0 and the display an em dash, with its source kept, so the model
 *  still passes every model check. For every number derived from
 *  Coherent's outputs. */
export const blank = (n: Num): Num => ({ value: 0, display: BLANK_DISPLAY, source: n.source });

/** A chart axis tick in design mode: its value kept, because it only
 *  places a gridline (the axis of a chart drawn from blank values still
 *  needs a span), and its display an em dash. Never for a number a page
 *  prints as a figure. */
export const blankLabel = (n: Num): Num => ({ value: n.value, display: BLANK_DISPLAY, source: n.source });
