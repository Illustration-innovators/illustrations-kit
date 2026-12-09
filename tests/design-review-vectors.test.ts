/* The shared design-review test vectors: the kit's placeholderOutputs,
   conditionMatches, caseFor and fillRevealedSamples against the JSON the
   portal's readers test.

   design-review-vectors.json is the platform's file without the entries
   that hold a real product's review.json, which are not public; nothing
   else is changed. The platform's whole file is checked in a private
   repository, byte for byte, against the installed kit. VECTORS_SHA256
   pins this one. Never edit it here: change the platform's file, take
   those entries out, and copy it over.

   Its "readerFiles" are what the portal's readers accept or refuse. The
   kit is stricter (unknown keys, for one), so it is held to one
   direction: it never accepts a file the portal refuses. Each refused
   file is checked against the most permissive target its own names allow
   (every field a request property, every output and run declared, every
   case shipped), and the kit must still find a problem. */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DESIGN_WORKBOOK_VERSION, SAMPLE_WORKBOOK_VERSION } from "../src/design.ts";
import { caseFor, conditionMatches, placeholderOutputs, sampleOutputs, type Condition, type PlaceholderRules } from "../src/placeholders.ts";
import { fillRevealedSamples, loadReviewExport, reviewJson, reviewProblems, type ReviewFileV1, type ReviewTarget } from "../src/review.ts";
import { kitRoot } from "./helpers.ts";
import { sampleDir } from "./sample-product.ts";

/** SHA-256 of the vector file. Change it only with the file. */
const VECTORS_SHA256 = "ff81a481433c00dc8ca8830aa709ffe560ee4cd52e89f29848da1f2a8dd15354";

interface Vectors {
  vectorsVersion: number;
  placeholders: { name: string; outputs: Record<string, unknown>; rules: PlaceholderRules; request: unknown; run: string | null; expect?: Record<string, unknown>; error?: string }[];
  conditions: { name: string; condition: Condition; request: unknown; expect: boolean }[];
  caseFor: { name: string; bases: { when: Condition; case: string }[]; defaultCase: string; request: unknown; expect: string }[];
  sampleFill: { name: string; review: Pick<ReviewFileV1, "sections" | "inputs">; before: Record<string, unknown>; after: Record<string, unknown>; expect: { request: Record<string, unknown>; filled: string[] } }[];
  samples: { name: string; outputs: Record<string, unknown>; rules: PlaceholderRules; request: unknown; run: string | null; expect?: Record<string, unknown>; error?: string }[];
  designWorkbookVersion: string;
  sampleWorkbookVersion: string;
  readerFiles: { name: string; file: unknown; accept: boolean; errorIncludes?: string }[];
}

const file = join(kitRoot, "tests", "design-review-vectors.json");
const vectors = JSON.parse(readFileSync(file, "utf8")) as Vectors;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The most permissive target a review file's own names allow. */
function permissiveTarget(file: unknown): ReviewTarget {
  const f = isObject(file) ? file : {};
  const properties: Record<string, unknown> = {};
  const addCondition = (c: unknown, depth = 0): void => {
    if (!isObject(c) || depth > 20) return;
    if (typeof c.field === "string") properties[c.field] ??= {};
    for (const k of ["all", "any"]) if (Array.isArray(c[k])) for (const x of c[k] as unknown[]) addCondition(x, depth + 1);
  };
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  for (const s of list(f.sections)) if (isObject(s)) addCondition(s.showWhen);
  for (const i of list(f.inputs)) {
    if (!isObject(i) || typeof i.field !== "string") continue;
    addCondition(i.showWhen);
    // A select with no options takes them from the schema's enum.
    properties[i.field] = i.control === "select" && !Object.hasOwn(i, "options") ? { enum: [i.sample ?? "option"] } : {};
  }
  for (const b of list(f.bases)) if (isObject(b)) addCondition(b.when);
  const placeholder = isObject(f.placeholder) ? f.placeholder : {};
  const outputs = new Set<string>(isObject(placeholder.keepColumns) ? Object.keys(placeholder.keepColumns) : []);
  const runs = new Set<string>();
  for (const r of list(placeholder.set)) {
    if (!isObject(r)) continue;
    addCondition(r.when);
    if (typeof r.output === "string") outputs.add(r.output);
    if (typeof r.run === "string") runs.add(r.run);
  }
  const cases = [f.defaultCase, ...list(f.bases).map((b) => (isObject(b) ? b.case : undefined))].filter((c): c is string => typeof c === "string");
  return {
    documents: typeof f.document === "string" ? [f.document] : [],
    operations: typeof f.operation === "string" ? { [f.operation]: { requestProperties: properties, outputs: [...outputs], runs: runs.size ? [...runs] : null } } : {},
    cases,
  };
}

describe("the shared design-review vectors", () => {
  it("are version 1, with every list the kit runs", () => {
    expect(vectors.vectorsVersion).toBe(1);
    for (const list of ["placeholders", "samples", "conditions", "caseFor", "sampleFill", "readerFiles"] as const) expect(vectors[list].length, list).toBeGreaterThan(0);
  });

  it("are the pinned file (VECTORS_SHA256), with no real product's review.json", () => {
    expect(createHash("sha256").update(readFileSync(file)).digest("hex")).toBe(VECTORS_SHA256);
    expect(vectors.readerFiles.filter((v) => v.name.startsWith("kit-built "))).toEqual([]);
  });

  it("name the kit's design-mode workbook version", () => {
    expect(vectors.designWorkbookVersion).toBe(DESIGN_WORKBOOK_VERSION);
  });

  it("name the kit's sample-mode workbook version", () => {
    expect(vectors.sampleWorkbookVersion).toBe(SAMPLE_WORKBOOK_VERSION);
  });

  describe.each(vectors.readerFiles.filter((v) => !v.accept))("readerFiles the portal refuses: $name", (v) => {
    it("the kit refuses too", () => {
      expect(reviewProblems(v.file, permissiveTarget(v.file))).not.toEqual([]);
    });
  });

  it("the permissive target accepts what the portal accepts, so a refusal above is the kit's own rule", () => {
    const refused = vectors.readerFiles.filter((v) => v.accept && reviewProblems(v.file, permissiveTarget(v.file)).length > 0).map((v) => v.name);
    // The kit refuses keys it does not know; the portal ignores them.
    expect(refused).toEqual(["unknown keys at every level are ignored"]);
  });

  it("the permissive target accepts a review.json the kit builds, which is written in the fixed key order", async () => {
    const review = reviewJson((await loadReviewExport(sampleDir)) as ReviewFileV1);
    expect(reviewProblems(review, permissiveTarget(review))).toEqual([]);
    expect(JSON.stringify(reviewJson(review))).toBe(JSON.stringify(review));
  });

  describe.each(vectors.placeholders)("placeholderOutputs: $name", (v) => {
    it(v.error === undefined ? "gives the expected outputs" : "refuses the rules", () => {
      const run = () => placeholderOutputs(v.outputs, v.rules, v.request, v.run);
      if (v.error !== undefined) expect(run).toThrow(v.error);
      else expect(run()).toEqual(v.expect);
    });
  });

  describe.each(vectors.samples)("sampleOutputs: $name", (v) => {
    it(v.error === undefined ? "gives the expected outputs" : "refuses the rules", () => {
      const run = () => sampleOutputs(v.outputs, v.rules, v.request, v.run);
      if (v.error !== undefined) expect(run).toThrow(v.error);
      else expect(run()).toEqual(v.expect);
    });
  });

  describe.each(vectors.conditions)("conditionMatches: $name", (v) => {
    it(`is ${String(v.expect)}`, () => {
      expect(conditionMatches(v.condition, v.request)).toBe(v.expect);
    });
  });

  describe.each(vectors.caseFor)("caseFor: $name", (v) => {
    it(`picks ${v.expect}`, () => {
      expect(caseFor({ bases: v.bases, defaultCase: v.defaultCase }, v.request)).toBe(v.expect);
    });
  });

  describe.each(vectors.sampleFill)("fillRevealedSamples: $name", (v) => {
    it("fills what the change shows, in order", () => {
      expect(fillRevealedSamples(v.review as ReviewFileV1, v.before, v.after)).toEqual(v.expect);
    });
  });
});
