/* A small JSON Schema checker for the tests and the release build.

   It supports the part of JSON Schema (2020-12) that products' request
   and model schemas use, and refuses any other keyword so a schema cannot quietly
   say more than is checked:
   type, enum, const, not, properties, required, additionalProperties
   (boolean or schema), items, $ref to "#/$defs/<name>", $defs, anyOf, oneOf,
   allOf, if/then/else, minimum, maximum, exclusiveMinimum, exclusiveMaximum,
   multipleOf, pattern, minLength, maxLength, minItems, maxItems, and the
   annotations $schema, $id, title, description, examples. */

import { isObject } from "./json.ts";

export interface SchemaProblem {
  path: string;
  message: string;
}

type Schema = Record<string, unknown> | boolean;

const ANNOTATIONS = new Set(["$schema", "$id", "title", "description", "examples", "$comment"]);
const KEYWORDS = new Set([
  "type", "enum", "const", "not", "properties", "required", "additionalProperties", "items", "$ref", "$defs",
  "anyOf", "oneOf", "allOf", "if", "then", "else", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum",
  "multipleOf", "pattern", "minLength", "maxLength", "minItems", "maxItems",
]);

function typeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}

function matchesType(v: unknown, t: string): boolean {
  const actual = typeOf(v);
  if (t === "number") return actual === "number" || actual === "integer";
  return actual === t;
}

const deepEqual = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function validateSchema(root: Record<string, unknown>, value: unknown): SchemaProblem[] {
  const defs = isObject(root.$defs) ? root.$defs : {};

  function resolve(ref: string): Schema {
    const m = /^#\/\$defs\/([A-Za-z0-9_-]+)$/.exec(ref);
    const target = m ? defs[m[1] ?? ""] : undefined;
    if (target === undefined || (typeof target !== "boolean" && !isObject(target))) {
      throw new Error(`Unsupported or unknown $ref ${ref}`);
    }
    return target as Schema;
  }

  function check(schema: Schema, v: unknown, path: string): SchemaProblem[] {
    if (schema === true) return [];
    if (schema === false) return [{ path, message: "no value is allowed here" }];
    for (const k of Object.keys(schema)) {
      if (!KEYWORDS.has(k) && !ANNOTATIONS.has(k)) throw new Error(`Unsupported schema keyword "${k}" at ${path}`);
    }
    const out: SchemaProblem[] = [];
    if (typeof schema.$ref === "string") out.push(...check(resolve(schema.$ref), v, path));
    if (schema.type !== undefined) {
      const types = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
      if (!types.some((t) => matchesType(v, t))) {
        out.push({ path, message: `must be of type ${types.join(" or ")} (is ${typeOf(v)})` });
        return out;
      }
    }
    if (Array.isArray(schema.enum) && !schema.enum.some((e) => deepEqual(e, v))) {
      out.push({ path, message: `must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}` });
    }
    if ("const" in schema && !deepEqual(schema.const, v)) out.push({ path, message: `must be ${JSON.stringify(schema.const)}` });
    if (schema.not !== undefined && check(schema.not as Schema, v, path).length === 0) out.push({ path, message: "matches a schema it must not match" });
    if (Array.isArray(schema.allOf)) for (const s of schema.allOf) out.push(...check(s as Schema, v, path));
    if (Array.isArray(schema.anyOf) && !schema.anyOf.some((s) => check(s as Schema, v, path).length === 0)) {
      out.push({ path, message: "matches none of the allowed forms" });
    }
    if (Array.isArray(schema.oneOf) && schema.oneOf.filter((s) => check(s as Schema, v, path).length === 0).length !== 1) {
      out.push({ path, message: "must match exactly one of the allowed forms" });
    }
    if (schema.if !== undefined) {
      const branch = check(schema.if as Schema, v, path).length === 0 ? schema.then : schema.else;
      if (branch !== undefined) out.push(...check(branch as Schema, v, path));
    }
    if (typeof v === "number") {
      if (typeof schema.minimum === "number" && v < schema.minimum) out.push({ path, message: `must be at least ${schema.minimum}` });
      if (typeof schema.maximum === "number" && v > schema.maximum) out.push({ path, message: `must be at most ${schema.maximum}` });
      if (typeof schema.exclusiveMinimum === "number" && v <= schema.exclusiveMinimum) out.push({ path, message: `must be above ${schema.exclusiveMinimum}` });
      if (typeof schema.exclusiveMaximum === "number" && v >= schema.exclusiveMaximum) out.push({ path, message: `must be below ${schema.exclusiveMaximum}` });
      if (typeof schema.multipleOf === "number" && !Number.isInteger(v / schema.multipleOf)) out.push({ path, message: `must be a multiple of ${schema.multipleOf}` });
    }
    if (typeof v === "string") {
      if (typeof schema.pattern === "string" && !new RegExp(schema.pattern, "u").test(v)) out.push({ path, message: `must match ${schema.pattern}` });
      if (typeof schema.minLength === "number" && [...v].length < schema.minLength) out.push({ path, message: `must have at least ${schema.minLength} characters` });
      if (typeof schema.maxLength === "number" && [...v].length > schema.maxLength) out.push({ path, message: `must have at most ${schema.maxLength} characters` });
    }
    if (Array.isArray(v)) {
      if (typeof schema.minItems === "number" && v.length < schema.minItems) out.push({ path, message: `must have at least ${schema.minItems} items` });
      if (typeof schema.maxItems === "number" && v.length > schema.maxItems) out.push({ path, message: `must have at most ${schema.maxItems} items` });
      if (schema.items !== undefined) v.forEach((item, i) => out.push(...check(schema.items as Schema, item, `${path}[${i}]`)));
    }
    if (isObject(v)) {
      const props = isObject(schema.properties) ? schema.properties : {};
      if (Array.isArray(schema.required)) {
        for (const k of schema.required as string[]) if (!Object.hasOwn(v, k)) out.push({ path: `${path}.${k}`, message: "is required" });
      }
      for (const [k, item] of Object.entries(v)) {
        if (Object.hasOwn(props, k)) out.push(...check(props[k] as Schema, item, `${path}.${k}`));
        else if (schema.additionalProperties !== undefined) out.push(...check(schema.additionalProperties as Schema, item, `${path}.${k}`));
      }
    }
    return out;
  }

  return check(root, value, "$");
}
