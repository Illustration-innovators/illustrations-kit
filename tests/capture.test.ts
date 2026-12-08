/* src/capture.ts: capturing saved cases through the portal, tried with a fake
   portal on the made-up samples (sample-one, contract 1; sample-runs, contract 2).
   Nothing here calls the network or writes into the samples. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureCases, loadLocalEnv, newCaseSources, portalFetch, readPortalAccess, readPortalConfig, savedCaseSources, type PortalCall, type PortalTarget } from "../src/capture.ts";
import { loadSourceLogic } from "../src/release.ts";
import { oneDir, oneKey, oneProduct, oneRoot, runsDir, runsKey, runsProduct, runsRoot } from "./sample-product.ts";

const META = { version: "9.9.9", version_id: "v-id", compiler_version: "1.0.0" };

/** A fake portal that records each call and answers with fixed outputs. */
function fakePortal(outputs: (target: PortalTarget) => unknown) {
  const calls: { target: PortalTarget; inputs: Record<string, unknown> }[] = [];
  const call: PortalCall = async (target, inputs) => {
    calls.push({ target, inputs });
    return { outputs: outputs(target), responseMeta: META, notes: [] };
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
  it("contract 1: sends prepare's inputs to the product and keeps the request, outputs and response meta", async () => {
    const logic = (await loadSourceLogic(oneRoot, oneKey)) as any;
    const saved = JSON.parse(readFileSync(join(oneDir, "fixtures", "basic.json"), "utf8"));
    const { call, calls } = fakePortal(() => saved.outputs);
    const [c] = await captureCases({ productDir: oneDir, product: oneProduct, logic, config: { target: { slug: "one" } }, sources: savedCaseSources(oneDir), call });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.target).toStrictEqual({ slug: "one" });
    const preparedOn = JSON.parse(readFileSync(join(oneDir, "fixtures", "context.json"), "utf8")).preparedOn;
    const prepared = logic.operations[Object.keys(logic.operations)[0]!].prepare(saved.request, { preparedOn, workbookVersion: null });
    expect(calls[0]!.inputs).toStrictEqual(prepared.inputs);
    expect(c!.name).toBe("basic");
    expect(c!.fixture).toStrictEqual({ request: saved.request, outputs: saved.outputs, responseMeta: META });
  });

  it("contract 2: one call per run, each to its service, with the inputs saved beside the answer", async () => {
    const logic = (await loadSourceLogic(runsRoot, runsKey)) as any;
    const services = Object.fromEntries(Object.keys(runsProduct.services).map((s) => [s, { slug: "runs", service: s }]));
    const saved = JSON.parse(readFileSync(join(runsDir, "fixtures", "small.json"), "utf8"));
    const { call, calls } = fakePortal((target) => {
      const run = Object.entries(saved.answers as Record<string, { outputs: unknown }>).find(([r]) => target.service === Object.values(runsProduct.operations)[0]!.runs[r]!.service);
      return run![1].outputs;
    });
    const [c] = await captureCases({ productDir: runsDir, product: runsProduct, logic, config: { services }, sources: savedCaseSources(runsDir, ["small"]), call });
    const runs = Object.values(runsProduct.operations)[0]!.runs;
    expect(calls.map((x) => x.target)).toStrictEqual(Object.keys(saved.answers).map((r) => services[runs[r]!.service]));
    const answers = c!.fixture.answers as Record<string, { inputs: unknown; responseMeta: unknown }>;
    expect(Object.keys(answers)).toStrictEqual(Object.keys(saved.answers));
    for (const [run, a] of Object.entries(answers)) {
      expect(a.inputs).toStrictEqual(saved.answers[run].inputs);
      expect(a.responseMeta).toStrictEqual(META);
    }
  });

  it("refuses a request prepare refuses, before calling the portal", async () => {
    const logic = (await loadSourceLogic(oneRoot, oneKey)) as any;
    const { call, calls } = fakePortal(() => ({}));
    await expect(
      captureCases({ productDir: oneDir, product: oneProduct, logic, config: { target: { slug: "one" } }, sources: [{ name: "bad", request: {} }], call }),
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
  it("contract 1 needs ILLUSTRATA_PRODUCT_<PRODUCT>, a slug", () => {
    expect(readPortalConfig(oneProduct, { ILLUSTRATA_PRODUCT_SAMPLE_ONE: "sample-one-test" })).toStrictEqual({ target: { slug: "sample-one-test" } });
    for (const bad of [undefined, "", "../other", "Sample One"]) expect(() => readPortalConfig(oneProduct, { ILLUSTRATA_PRODUCT_SAMPLE_ONE: bad })).toThrow(/^ILLUSTRATA_PRODUCT_SAMPLE_ONE is not set/);
  });

  it("contract 2 with several services names the service, or uses that service's own product", () => {
    const [first, second, ...rest] = Object.keys(runsProduct.services);
    expect(second).toBeDefined();
    const env: Record<string, string> = { ILLUSTRATA_PRODUCT_SAMPLE_RUNS: "runs" };
    const named = Object.fromEntries([first!, second!, ...rest].map((n) => [n, { slug: "runs", service: n }]));
    expect(readPortalConfig(runsProduct, env).services).toStrictEqual(named);
    env[`ILLUSTRATA_PRODUCT_SAMPLE_RUNS_${second!.toUpperCase()}`] = "other";
    expect(readPortalConfig(runsProduct, env).services).toStrictEqual({ ...named, [second!]: { slug: "other" } });
  });

  it("contract 2 with one service leaves the service out", () => {
    const [first] = Object.entries(runsProduct.services);
    const product = { ...runsProduct, services: Object.fromEntries([first!]) } as typeof runsProduct;
    expect(readPortalConfig(product, { ILLUSTRATA_PRODUCT_SAMPLE_RUNS: "runs" }).services).toStrictEqual({ [first![0]]: { slug: "runs" } });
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

describe("the portal", () => {
  afterEach(() => void vi.unstubAllGlobals());

  it("needs an https address (http only on this machine) and a key", () => {
    const key = "test-key";
    expect(readPortalAccess({ ILLUSTRATA_API_URL: "https://portal.test/", ILLUSTRATA_API_KEY: key })).toStrictEqual({ url: "https://portal.test", key });
    expect(readPortalAccess({ ILLUSTRATA_API_URL: "http://localhost:3002", ILLUSTRATA_API_KEY: key }).url).toBe("http://localhost:3002");
    for (const bad of [undefined, "http://portal.test", "http://localhost.portal.test", "https://portal.test/api", "https://a@portal.test"]) {
      expect(() => readPortalAccess({ ILLUSTRATA_API_URL: bad, ILLUSTRATA_API_KEY: key })).toThrow(/^ILLUSTRATA_API_URL is not set/);
    }
    expect(() => readPortalAccess({ ILLUSTRATA_API_URL: "https://portal.test" })).toThrow(/^ILLUSTRATA_API_KEY is not set/);
  });

  it("posts the inputs to cv-outputs and reads the outputs, versions and notes", async () => {
    const fetched = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ response_data: { outputs: { A: 1 }, warnings: ["w"], errors: null }, response_meta: { call_id: "c", ...META } }));
    vi.stubGlobal("fetch", fetched);
    const answer = await portalFetch({ url: "https://portal.test", key: "test-key" })({ slug: "runs", service: "rates" }, { Premium: 1 });
    expect(answer).toStrictEqual({ outputs: { A: 1 }, responseMeta: META, notes: ['warnings: ["w"]'] });
    const [url, init] = fetched.mock.calls[0]!;
    expect(url).toBe("https://portal.test/api/runs/cv-outputs?service=rates");
    expect(init).toMatchObject({ method: "POST", redirect: "error", body: '{"inputs":{"Premium":1}}', headers: { Authorization: "Bearer test-key" } });
  });

  it("reports a refusal with the portal's message and request ID, never the key", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ success: false, message: "Not authorized.", requestId: "r1" }, { status: 403 }));
    const error = await portalFetch({ url: "https://portal.test", key: "test-key" })({ slug: "one" }, {}).catch((e: Error) => e);
    expect(String(error)).toContain("The portal answered HTTP 403 for /api/one/cv-outputs: Not authorized. (request r1");
    expect(String(error)).not.toContain("test-key");
  });
});
