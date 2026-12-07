/* src/capture.ts: capturing saved cases from Spark, tried with a fake Spark
   on the made-up samples (sample-one, contract 1; sample-runs, contract 2).
   Nothing here calls the network or writes into the samples. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { captureCases, loadLocalEnv, newCaseSources, readSparkConfig, savedCaseSources, sparkKey, type SparkCall } from "../src/capture.ts";
import { loadSourceLogic } from "../src/release.ts";
import { oneDir, oneKey, oneProduct, oneRoot, runsDir, runsKey, runsProduct, runsRoot } from "./sample-product.ts";

const META = { version: "9.9.9", version_id: "v-id", compiler_version: "1.0.0" };

/** A fake Spark that records each call and answers with fixed outputs. */
function fakeSpark(outputs: (url: string) => unknown) {
  const calls: { url: string; inputs: Record<string, unknown> }[] = [];
  const call: SparkCall = async (url, inputs) => {
    calls.push({ url, inputs });
    return { outputs: outputs(url), responseMeta: META, notes: [] };
  };
  return { call, calls };
}

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "capture-test-"));
  temps.push(d);
  return d;
};

describe("captureCases", () => {
  it("contract 1: sends prepare's inputs to the url and keeps the request, outputs and response meta", async () => {
    const logic = (await loadSourceLogic(oneRoot, oneKey)) as any;
    const saved = JSON.parse(readFileSync(join(oneDir, "fixtures", "basic.json"), "utf8"));
    const { call, calls } = fakeSpark(() => saved.outputs);
    const [c] = await captureCases({ productDir: oneDir, product: oneProduct, logic, config: { tenant: "t", url: "https://spark.test/one/execute" }, sources: savedCaseSources(oneDir), call });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://spark.test/one/execute");
    const preparedOn = JSON.parse(readFileSync(join(oneDir, "fixtures", "context.json"), "utf8")).preparedOn;
    const prepared = logic.operations[Object.keys(logic.operations)[0]!].prepare(saved.request, { preparedOn, workbookVersion: null });
    expect(calls[0]!.inputs).toStrictEqual(prepared.inputs);
    expect(c!.name).toBe("basic");
    expect(c!.fixture).toStrictEqual({ request: saved.request, outputs: saved.outputs, responseMeta: META });
  });

  it("contract 2: one call per run, each to its service's url, with the inputs saved beside the answer", async () => {
    const logic = (await loadSourceLogic(runsRoot, runsKey)) as any;
    const services = Object.fromEntries(Object.keys(runsProduct.services).map((s) => [s, `https://spark.test/${s}/execute`]));
    const saved = JSON.parse(readFileSync(join(runsDir, "fixtures", "small.json"), "utf8"));
    const { call, calls } = fakeSpark((url) => {
      const run = Object.entries(saved.answers as Record<string, { outputs: unknown }>).find(([r]) => url.includes(Object.values(runsProduct.operations)[0]!.runs[r]!.service));
      return run![1].outputs;
    });
    const [c] = await captureCases({ productDir: runsDir, product: runsProduct, logic, config: { tenant: "t", services }, sources: savedCaseSources(runsDir, ["small"]), call });
    const runs = Object.values(runsProduct.operations)[0]!.runs;
    expect(calls.map((x) => x.url)).toStrictEqual(Object.keys(saved.answers).map((r) => services[runs[r]!.service]));
    const answers = c!.fixture.answers as Record<string, { inputs: unknown; responseMeta: unknown }>;
    expect(Object.keys(answers)).toStrictEqual(Object.keys(saved.answers));
    for (const [run, a] of Object.entries(answers)) {
      expect(a.inputs).toStrictEqual(saved.answers[run].inputs);
      expect(a.responseMeta).toStrictEqual(META);
    }
  });

  it("refuses a request prepare refuses, before calling Spark", async () => {
    const logic = (await loadSourceLogic(oneRoot, oneKey)) as any;
    const { call, calls } = fakeSpark(() => ({}));
    await expect(
      captureCases({ productDir: oneDir, product: oneProduct, logic, config: { tenant: "t", url: "https://spark.test/one/execute" }, sources: [{ name: "bad", request: {} }], call }),
    ).rejects.toThrow(/^Case bad: prepare refused the request/);
    expect(calls).toHaveLength(0);
  });
});

describe("the case sources", () => {
  it("refuses a saved case name that does not exist", () => {
    expect(() => savedCaseSources(oneDir, ["nope"])).toThrow("There is no saved case nope (fixtures/nope.json)");
  });

  it("takes new cases from <case>.request.json files and refuses one already saved", () => {
    const folder = tempDir();
    writeFileSync(join(folder, "fresh-case.request.json"), '{"a":1}');
    expect(newCaseSources(oneDir, folder)).toStrictEqual([{ name: "fresh-case", request: { a: 1 } }]);
    writeFileSync(join(folder, "basic.request.json"), "{}");
    expect(() => newCaseSources(oneDir, folder)).toThrow("fixtures/basic.json already exists; recapture it without --new");
  });
});

describe("where to send, from the environment", () => {
  const url = "https://spark.test/x/execute";

  it("contract 1 needs SPARK_TENANT and SPARK_URL_<PRODUCT>, an https execute url", () => {
    expect(readSparkConfig(oneProduct, { SPARK_TENANT: "t", SPARK_URL_SAMPLE_ONE: url })).toStrictEqual({ tenant: "t", url });
    expect(() => readSparkConfig(oneProduct, { SPARK_TENANT: "t", SPARK_URL_SAMPLE_ONE: "http://spark.test/x/execute" })).toThrow(/^SPARK_URL_SAMPLE_ONE is not set/);
    expect(() => readSparkConfig(oneProduct, { SPARK_URL_SAMPLE_ONE: url })).toThrow(/^SPARK_TENANT is not set/);
  });

  it("contract 2 with several services needs SPARK_URL_<PRODUCT>_<SERVICE> for each", () => {
    const names = Object.keys(runsProduct.services);
    expect(names.length).toBeGreaterThan(1);
    const env: Record<string, string> = { SPARK_TENANT: "t" };
    for (const n of names) env[`SPARK_URL_SAMPLE_RUNS_${n.toUpperCase()}`] = `https://spark.test/${n}/execute`;
    expect(readSparkConfig(runsProduct, env).services).toStrictEqual(Object.fromEntries(names.map((n) => [n, `https://spark.test/${n}/execute`])));
    delete env[`SPARK_URL_SAMPLE_RUNS_${names[1]!.toUpperCase()}`];
    expect(() => readSparkConfig(runsProduct, env)).toThrow(new RegExp(`^SPARK_URL_SAMPLE_RUNS_${names[1]!.toUpperCase()} is not set`));
  });

  it("reads .env at the repository root, keeping what the terminal already set", () => {
    const root = tempDir();
    writeFileSync(join(root, ".env"), "CAPTURE_TEST_A=from-file\nCAPTURE_TEST_B=from-file\n");
    process.env.CAPTURE_TEST_B = "from-terminal";
    try {
      loadLocalEnv(root);
      expect(process.env.CAPTURE_TEST_A).toBe("from-file");
      expect(process.env.CAPTURE_TEST_B).toBe("from-terminal");
    } finally {
      delete process.env.CAPTURE_TEST_A;
      delete process.env.CAPTURE_TEST_B;
    }
  });
});

describe("the key", () => {
  it("is read from the environment, or refused with how to set it", () => {
    expect(sparkKey({ SPARK_API_KEY: "test-key" })).toBe("test-key");
    expect(() => sparkKey({})).toThrow(/No Spark API key/);
  });
});
