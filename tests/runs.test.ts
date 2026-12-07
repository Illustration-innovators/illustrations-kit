/* Runtime contract 2: services and runs, saved cases with one answer per
   run, run-qualified output sources, and release.json schemaVersion 2.
   The product is the made-up sample in tests/sample-runs/. */

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkDeclaredSources, parseRunOutputRef } from "../src/checks.ts";
import {
  answersFor,
  approveFixtures,
  jsonText,
  listCases,
  loadCase,
  loadCase2,
  loadPreparedOn,
  preparedRunsProblems,
  readGolden,
  runCase2,
  savedAnswerProblems,
  serviceVersionProblems,
} from "../src/fixtures.ts";
import { canonicalManifest, parseCanonicalReleaseJson } from "../src/publish.ts";
import {
  buildRelease,
  bundleLogic,
  checkLogicExports,
  checkModel,
  checkProduct,
  contractJson,
  declarationMismatches,
  loadLogicFromCode,
  manifestVersionProblems,
  scanLogicCode,
  verifyReleaseDir,
  type BuiltRelease,
} from "../src/release.ts";
import { labelProblem, MAX_RUNS, MAX_SERVICES } from "../src/runs.ts";
import type { Logic2, ProductDefinition2 } from "../src/types.ts";
import { clone, projectCopy, SOURCE_REPOSITORY } from "./helpers.ts";
import { runsDefinitionKey, runsDir, runsKey, runsLogic as logic, runsProduct as product, runsRoot, sampleLogic, sampleProduct } from "./sample-product.ts";

const RUNS = ["current", "guaranteed", "rates"];
const preparedOn = loadPreparedOn(runsDir);
const cases = listCases(runsDir);

/** A copy of the sample product with a change, as product.ts might declare it. */
const changed = (change: (p: any) => void): ProductDefinition2 => {
  const p = clone(product) as any;
  change(p);
  return p as ProductDefinition2;
};

/** A temporary copy of the sample's repository, for builds that change a file. */
const copies: string[] = [];
const copyOfSample = () => {
  const root = projectCopy(runsRoot);
  copies.push(root);
  return { root, productDir: join(root, "products", runsKey) };
};
afterAll(() => {
  for (const c of copies) rmSync(c, { recursive: true, force: true });
});

describe("a contract 2 product's declarations", () => {
  it("pass for the sample: two services, three runs, two of them on one service", () => {
    expect(checkProduct(product)).toStrictEqual([]);
    expect(Object.keys(product.services)).toStrictEqual(["values", "rates"]);
    expect(Object.values(product.operations.illustrate!.runs).map((r) => r.service)).toStrictEqual(["values", "values", "rates"]);
  });

  it.each([
    ["a run naming an unknown service", (p: any) => (p.operations.illustrate.runs.rates.service = "prices"), 'operation illustrate: run rates names service "prices", which is not declared'],
    ["an unused service", (p: any) => (p.services.extra = { label: "Extra", workbook: { inputs: ["A"], outputs: ["B"] } }), "service extra is not used by any run"],
    ["no services", (p: any) => (p.services = {}), "a contract 2 release needs at least one service"],
    ["no runs", (p: any) => (p.operations.illustrate.runs = {}), "operation illustrate: needs at least one run"],
    ["an empty service label", (p: any) => (p.services.values.label = ""), "service values: label must not be empty"],
    ["a run label of 61 characters", (p: any) => (p.operations.illustrate.runs.current.label = "x".repeat(61)), "operation illustrate: run current: label must be at most 60 characters (has 61 UTF-16 code units)"],
    ["a label with a space at the end", (p: any) => (p.services.rates.label = "Rates "), "service rates: label must not start or end with a space"],
    ["a label with a line break", (p: any) => (p.services.rates.label = "Rates\nTable"), "service rates: label must be printable (no control or format characters)"],
    ["a service name that is not a name", (p: any) => {
      p.services["Rates-2"] = p.services.rates;
      delete p.services.rates;
      p.operations.illustrate.runs.rates.service = "Rates-2";
    }, 'service name "Rates-2" must match ^[a-z][A-Za-z0-9]*$'],
    ["a run name that is not a name", (p: any) => (p.operations.illustrate.runs = { "1st": p.operations.illustrate.runs.current, ...p.operations.illustrate.runs }), 'operation illustrate: run name "1st" must match ^[a-z][A-Za-z0-9]*$'],
    ["a service whose outputs are empty", (p: any) => (p.services.rates.workbook.outputs = []), "service rates: workbook outputs must not be empty"],
    ["a service with an input twice", (p: any) => (p.services.values.workbook.inputs = ["Years", "Years"]), "service values: workbook inputs has a name twice"],
    ["a workbook on a contract 2 operation", (p: any) => (p.operations.illustrate.workbook = { inputs: ["A"], outputs: ["B"] }), "operation illustrate: a contract 2 operation declares runs, not workbook; the workbook lists belong to its services"],
    ["a runtime contract the kit does not know", (p: any) => (p.runtimeContract = 3), "runtimeContract 3 must be 1 or 2 (or left out, for 1)"],
    ["an extra key on a service", (p: any) => (p.services.rates.url = "https://example.com"), 'service rates has an unknown key "url"'],
    ["an extra key on a service's workbook", (p: any) => (p.services.rates.workbook.version = "0.1.0"), 'service rates: workbook has an unknown key "version"'],
    ["an extra key on a run", (p: any) => (p.operations.illustrate.runs.current.inputs = {}), 'operation illustrate: run current has an unknown key "inputs"'],
    ["an extra key on an operation", (p: any) => (p.operations.illustrate.order = []), 'operation illustrate has an unknown key "order"'],
  ])("refuse %s", (_why, change, message) => {
    expect(checkProduct(changed(change))).toContain(message);
  });

  it(`refuse more than ${MAX_SERVICES} services and more than ${MAX_RUNS} runs`, () => {
    const many = changed((p) => {
      for (const s of ["a", "b", "c", "d"]) {
        p.services[s] = { label: s.toUpperCase(), workbook: { inputs: ["X"], outputs: ["Y"] } };
        p.operations.illustrate.runs[`run${s}`] = { service: s, label: `Run ${s}` };
      }
    });
    expect(checkProduct(many)).toStrictEqual([
      "at most 4 services are allowed (has 6)",
      "operation illustrate: at most 4 runs are allowed (has 7)",
    ]);
    const four = changed((p) => {
      p.operations.illustrate.runs.another = { service: "rates", label: "Another" };
    });
    expect(checkProduct(four)).toStrictEqual([]);
  });

  it("refuse services and runs on a contract 1 product", () => {
    const v1 = clone(sampleProduct) as any;
    expect(checkProduct(v1)).toStrictEqual([]);
    v1.services = { values: { label: "Values", workbook: { inputs: ["A"], outputs: ["B"] } } };
    v1.operations.illustrate.runs = {};
    expect(checkProduct(v1)).toStrictEqual([
      "services are only for runtimeContract 2; a contract 1 product declares a workbook per operation",
      "operation illustrate: runs are only for runtimeContract 2",
    ]);
  });

  it("count a label's length in characters, not bytes", () => {
    expect(labelProblem("É".repeat(60))).toBeNull();
    expect(labelProblem("Contract values")).toBeNull();
    expect(labelProblem(" ")).toBe("must not start or end with a space");
    expect(labelProblem(7)).toBe("must be text");
  });

  it("follow the portal's label rule: 1 to 60 UTF-16 code units, trimmed, no control, format or separator character", () => {
    const bad = "must be printable (no control or format characters)";
    expect(labelProblem("Rates \u202E reversed")).toBe(bad); // bidi override
    expect(labelProblem("Zero\u200Bwidth")).toBe(bad);
    expect(labelProblem("Soft\u00ADhyphen")).toBe(bad);
    expect(labelProblem("Tab\there")).toBe(bad);
    expect(labelProblem("Delete\u007F")).toBe(bad);
    expect(labelProblem("BO\uFEFFM")).toBe(bad);
    expect(labelProblem("Line\u2028break")).toBe(bad);
    expect(labelProblem("Rates ")).toBe("must not start or end with a space");
    for (const ok of ["Rates 100%", "Current + guaranteed", "Run #2", "Values / rates", "Crédit à l'année", "Contract values \u2013 current", "A-B \u2014 C"]) {
      expect(labelProblem(ok), ok).toBeNull();
    }
    // Counted in UTF-16 code units, as the portal counts: an emoji is two.
    expect(labelProblem("\u{1F600}".repeat(30))).toBeNull();
    expect(labelProblem("\u{1F600}".repeat(30) + "x")).toBe("must be at most 60 characters (has 61 UTF-16 code units)");
  });
});

describe("the logic's runtime contract", () => {
  it("must be the one product.ts declares", () => {
    expect(checkLogicExports(logic, product)).toStrictEqual([]);
    expect(checkLogicExports(sampleLogic, product)).toContain("runtimeContract must be 2, as product.ts declares (logic.ts says 1)");
    expect(checkLogicExports(logic, sampleProduct)).toContain("runtimeContract must be 1, as product.ts declares (logic.ts says 2)");
  });
});

describe("what prepare returns", () => {
  const prepared = () => {
    const result = logic.operations.illustrate!.prepare({ Premium: 1000, Years: 2 }, { preparedOn });
    if (!result.ok) throw new Error("expected ok");
    return clone(result.runs) as Record<string, any>;
  };

  it("is exactly the declared runs, each with its service's inputs only", () => {
    expect(Object.keys(prepared())).toStrictEqual(RUNS);
    expect(preparedRunsProblems(product, "illustrate", prepared())).toStrictEqual([]);
  });

  it.each<[string, (r: any) => unknown, string[]]>([
    ["a missing run", (r: any) => delete r.rates, ["prepare returned no run rates"]],
    ["an extra run", (r: any) => (r.stress = { inputs: {} }), ["prepare returned run stress, which is not declared"]],
    ["an input its service does not declare", (r: any) => (r.rates.inputs.Premium = 1), ["run rates: inputs Premium are not declared inputs of service rates"]],
    ["a run that is not exactly { inputs }", (r: any) => (r.current.service = "values"), ["run current: prepare must return exactly { inputs } with inputs an object"]],
    ["inputs that are not an object", (r: any) => (r.current.inputs = [1]), ["run current: prepare must return exactly { inputs } with inputs an object"]],
    ...["toString", "constructor", "valueOf", "hasOwnProperty", "__proto__"].map((name) => [
      `an extra run named ${name}`,
      (r: any) => Object.defineProperty(r, name, { value: { inputs: {} }, enumerable: true }),
      [`prepare returned run ${name}, which is not declared`],
    ] as [string, (r: any) => unknown, string[]]),
  ])("is refused with %s", (_why, change, problems) => {
    const runs = prepared();
    change(runs);
    expect(preparedRunsProblems(product, "illustrate", runs)).toStrictEqual(problems);
  });

  it("makes a saved case fail when prepare leaves a run out or adds one", () => {
    const c = loadCase2(runsDir, "small", RUNS);
    const withRuns = (edit: (r: any) => void): Logic2 => ({
      ...logic,
      operations: {
        illustrate: {
          prepare: (request, context) => {
            const result = logic.operations.illustrate!.prepare(request, context);
            if (result.ok) edit(result.runs);
            return result;
          },
          shape: logic.operations.illustrate!.shape,
        },
      },
    });
    expect(() => runCase2(withRuns((r) => delete r.guaranteed), product, "illustrate", c, preparedOn)).toThrow(/prepare returned no run guaranteed/);
    expect(() => runCase2(withRuns((r) => (r.extra = { inputs: {} })), product, "illustrate", c, preparedOn)).toThrow(/prepare returned run extra, which is not declared/);
    expect(() => runCase2(withRuns((r) => (r.current.inputs.Bonus = 1)), product, "illustrate", c, preparedOn)).toThrow(/run current: inputs Bonus are not declared inputs of service values/);
  });

  it("reports every problem with a bad request, field by field", () => {
    const result = logic.operations.illustrate!.prepare({ Premium: -1, Years: 11, Extra: true }, { preparedOn });
    expect(result).toStrictEqual({
      ok: false,
      problems: [
        { field: "Premium", message: "must be a number above 0" },
        { field: "Years", message: "must be a whole number from 1 to 10" },
        { field: "Extra", message: "is not a field of this request" },
      ],
    });
  });
});

describe("contract 2 saved cases", () => {
  it("are { request, answers: { <run>: { inputs, outputs, responseMeta } } } with every declared run", () => {
    expect(cases).toStrictEqual(["large", "small"]);
    const c = loadCase2(runsDir, "small", RUNS);
    expect(Object.keys(c.answers)).toStrictEqual(RUNS);
    expect(answersFor(c, RUNS).rates).toStrictEqual({ outputs: { Rates: [{ Rate: 0.035 }] }, workbookVersion: "0.2.0" });
  });

  it.each(cases)("run through the source logic to their approved model: %s", (name) => {
    const { model } = runCase2(logic, product, "illustrate", loadCase2(runsDir, name, RUNS), preparedOn);
    expect(jsonText(model)).toBe(jsonText(readGolden(runsDir, name)));
    expect(checkModel(product, "illustrate", model)).toStrictEqual([]);
  });

  it("give shape the answers in declared order, each with its own workbook version", () => {
    let seen: unknown;
    const spy: Logic2 = { ...logic, operations: { illustrate: { prepare: logic.operations.illustrate!.prepare, shape: (answers, request, context) => ((seen = { order: Object.keys(answers), versions: Object.values(answers).map((a) => a.workbookVersion), context }), logic.operations.illustrate!.shape(answers, request, context)) } } };
    runCase2(spy, product, "illustrate", loadCase2(runsDir, "small", RUNS), preparedOn);
    expect(seen).toStrictEqual({ order: RUNS, versions: ["0.1.0", "0.1.0", "0.2.0"], context: { preparedOn } });
  });

  const withFile = (text: unknown, run: (dir: string) => void) => {
    const { productDir } = copyOfSample();
    writeFileSync(join(productDir, "fixtures", "small.json"), typeof text === "string" ? text : jsonText(text));
    run(productDir);
  };
  const small = () => JSON.parse(readFileSync(join(runsDir, "fixtures", "small.json"), "utf8")) as any;

  it.each([
    ["a contract 1 case file", () => ({ request: small().request, outputs: {}, responseMeta: {} }), /must have exactly the keys request, answers \(has request, outputs, responseMeta\)/],
    ["an extra top-level key", () => ({ ...small(), note: "x" }), /must have exactly the keys request, answers/],
    ["a missing run", () => { const f = small(); delete f.answers.rates; return f; }, /answers must have exactly the declared runs current, guaranteed, rates; missing rates/],
    ["an extra run", () => { const f = small(); f.answers.stress = f.answers.rates; return f; }, /not declared stress/],
    ["an answer with an extra key", () => { const f = small(); f.answers.current.callId = "x"; return f; }, /answers\.current must have exactly the keys inputs, outputs, responseMeta/],
    ["outputs that are not an object", () => { const f = small(); f.answers.current.outputs = []; return f; }, /answers\.current\.outputs must be an object/],
    ["an answer without inputs", () => { const f = small(); delete f.answers.rates.inputs; return f; }, /answers\.rates must have exactly the keys inputs, outputs, responseMeta/],
    ["inputs that are not an object", () => { const f = small(); f.answers.rates.inputs = null; return f; }, /answers\.rates\.inputs must be an object/],
  ])("refuse %s", (_why, file, message) => {
    withFile(file(), (dir) => expect(() => loadCase2(dir, "small", RUNS)).toThrow(message));
  });

  it("are refused by the contract 1 reader, and a contract 1 case by the build of a contract 2 product", async () => {
    expect(() => loadCase(runsDir, "small")).toThrow(/must have exactly the keys request, outputs, responseMeta/);
    const { root, productDir } = copyOfSample();
    writeFileSync(join(productDir, "fixtures", "small.json"), jsonText({ request: small().request, outputs: {}, responseMeta: {} }));
    await expect(buildRelease({ repoRoot: root, productKey: runsKey, outRoot: join(root, "out"), sourceRepository: "a/b", sourceCommit: null })).rejects.toThrow(/fixtures\/small\.json must have exactly the keys request, answers/);
  });

  it("refuse answers saved under the wrong run: current and guaranteed swapped", () => {
    const c = loadCase2(runsDir, "small", RUNS);
    const { current, guaranteed } = c.answers;
    c.answers = { current: guaranteed!, guaranteed: current!, rates: c.answers.rates! };
    expect(() => runCase2(logic, product, "illustrate", c, preparedOn)).toThrow(
      "Case small: run current: the saved inputs differ from what prepare returns for this request (Scenario: saved 0, prepare 1); run guaranteed: the saved inputs differ from what prepare returns for this request (Scenario: saved 1, prepare 0)",
    );
  });

  it("refuse saved inputs that drifted from what prepare returns, and the build refuses the case", async () => {
    const c = loadCase2(runsDir, "small", RUNS);
    c.answers.rates!.inputs = { Years: 4 };
    expect(() => runCase2(logic, product, "illustrate", c, preparedOn)).toThrow(/run rates: the saved inputs differ from what prepare returns for this request \(Years: saved 4, prepare 3\)/);
    const { root, productDir } = copyOfSample();
    const f = small();
    f.answers.current.inputs.Premium = 50001;
    writeFileSync(join(productDir, "fixtures", "small.json"), jsonText(f));
    await expect(buildRelease({ repoRoot: root, productKey: runsKey, outRoot: join(root, "out"), sourceRepository: "a/b", sourceCommit: null })).rejects.toThrow(/Case small: run current: the saved inputs differ[^]*Premium: saved 50001, prepare 50000/);
  });

  it("accept saved inputs in another key order", () => {
    const c = loadCase2(runsDir, "small", RUNS);
    c.answers.current!.inputs = { Scenario: 1, Years: 3, Premium: 50000 };
    expect(() => runCase2(logic, product, "illustrate", c, preparedOn)).not.toThrow();
  });

  it("refuse an answer without a declared output of its run's service", () => {
    const c = loadCase2(runsDir, "small", RUNS);
    c.answers.rates!.outputs = { Rate: 0.035 };
    expect(() => runCase2(logic, product, "illustrate", c, preparedOn)).toThrow("Case small: run rates: the answer has no Rates, declared outputs of service rates");
  });

  it("refuse two runs of one service answered by different workbook versions", () => {
    const c = loadCase2(runsDir, "small", RUNS);
    expect(serviceVersionProblems(product, "illustrate", c)).toStrictEqual([]);
    c.answers.guaranteed!.responseMeta = { ...c.answers.guaranteed!.responseMeta, version_id: "33333333-3333-4333-8333-333333333333" };
    expect(serviceVersionProblems(product, "illustrate", c)).toStrictEqual([
      'runs current and guaranteed use service values but report different version_id ("11111111-1111-4111-8111-111111111111", "33333333-3333-4333-8333-333333333333")',
    ]);
    expect(() => runCase2(logic, product, "illustrate", c, preparedOn)).toThrow(/report different version_id/);
  });

  it("are approved by approveFixtures to the same files", () => {
    const { productDir } = copyOfSample();
    const written = approveFixtures(productDir, product, logic, "illustrate", (m) => checkModel(product, "illustrate", m).map((p) => p.message));
    expect(written).toStrictEqual(["large.model.json", "small.model.json"]);
    for (const name of cases) expect(readFileSync(join(productDir, "fixtures", `${name}.model.json`), "utf8")).toBe(readFileSync(join(runsDir, "fixtures", `${name}.model.json`), "utf8"));
  });

  it("are not approved when a model has an unqualified output source", () => {
    const { productDir } = copyOfSample();
    const before = readFileSync(join(productDir, "fixtures", "small.model.json"), "utf8");
    expect(() => approveFixtures(productDir, product, logic, "illustrate", (m) => {
      const bad = clone(m) as any;
      bad.rate.source.ref = "Rates[0].Rate";
      return checkModel(product, "illustrate", bad).map((p) => p.message);
    })).toThrow(/does not name its run/);
    expect(readFileSync(join(productDir, "fixtures", "small.model.json"), "utf8")).toBe(before);
  });
});

describe("names that every object inherits", () => {
  const names = ["toString", "constructor", "valueOf", "hasOwnProperty"];

  it.each(names)("are not found as a run, service or operation: %s", (name) => {
    const c = loadCase2(runsDir, "small", RUNS);
    expect(() => runCase2(logic, product, "illustrate", { ...c, answers: { ...c.answers } }, preparedOn)).not.toThrow();
    expect(preparedRunsProblems(product, name, {})).toStrictEqual([`unknown operation ${name}`]);
    expect(checkModel(product, name, readGolden(runsDir, "small"))).toStrictEqual([{ path: "$", message: `unknown operation ${name}` }]);
    expect(checkProduct(changed((p) => (p.operations.illustrate.runs.rates.service = name)))).toContain(`operation illustrate: run rates names service "${name}", which is not declared`);
    expect(() => runCase2(logic, product, name, c, preparedOn)).toThrow(`The logic has no operation "${name}"`);
  });

  it.each(names)("are not found as a run's service inputs: %s", (name) => {
    const runs = { current: { inputs: { Premium: 1, Years: 1, Scenario: 1 } }, guaranteed: { inputs: { Premium: 1, Years: 1, Scenario: 0, [name]: 1 } }, rates: { inputs: { Years: 1 } } };
    expect(preparedRunsProblems(product, "illustrate", runs)).toStrictEqual([`run guaranteed: inputs ${name} are not declared inputs of service values`]);
  });

  it.each(names)("are not a declared output of a saved answer: %s", (name) => {
    const p = changed((q) => q.services.rates.workbook.outputs.push(name));
    const c = loadCase2(runsDir, "small", RUNS);
    expect(savedAnswerProblems(p, "illustrate", c, runCase2(logic, product, "illustrate", c, preparedOn).runs)).toStrictEqual([`run rates: the answer has no ${name}, declared outputs of service rates`]);
  });

  it.each(names)("are not a declared run or output in a source reference: %s", (name) => {
    const declared = { runs: { current: ["Ledger"] }, constants: [], derivations: [] };
    const num = (ref: string) => ({ modelVersion: "1", x: { value: 1, display: "1", source: { kind: "output", ref } } });
    expect(checkDeclaredSources(num(`${name}:Ledger`), declared)).toHaveLength(1);
    expect(checkDeclaredSources(num(`current:${name}`), declared)).toHaveLength(1);
    expect(checkDeclaredSources({ modelVersion: "1", x: { value: 1, display: "1", source: { kind: "constant", ref: name } } }, declared)).toHaveLength(1);
  });
});

describe("run-qualified output sources", () => {
  const num = (ref: string) => ({ value: 1, display: "1", source: { kind: "output", ref } });
  const declared = { runs: { current: ["Ledger"], guaranteed: ["Ledger"], rates: ["Rates"] }, constants: [], derivations: [] };
  const problems = (ref: string) => checkDeclaredSources({ modelVersion: "1", x: num(ref) }, declared).map((p) => p.message);

  it("pass a declared run and an output of its service, with or without a path", () => {
    for (const ref of ["current:Ledger[7].CV", "guaranteed:Ledger", "rates:Rates[0].Rate", "current:Ledger[0].Contract Value"]) expect(problems(ref), ref).toStrictEqual([]);
  });

  it.each([
    ["no run", "Ledger[7].CV", 'output reference "Ledger[7].CV" does not name its run: write <run>:<Output>, for example current:Ledger[7].CV'],
    ["a run that is not declared", "stress:Ledger[0].CV", 'run "stress" in "stress:Ledger[0].CV" is not a declared run'],
    ["an output of another run's service", "rates:Ledger[0].CV", 'output "Ledger" is not a declared output of run rates\'s service'],
    ["an output no service declares", "current:MVA", 'output "MVA" is not a declared output of run current\'s service'],
    ["a malformed path", "current:Ledger[x].CV", 'output reference "current:Ledger[x].CV" is not <run>:<Output> followed by [index] or .column parts'],
    ["a run name that is not a name", "Current:Ledger", 'output reference "Current:Ledger" does not name its run: write <run>:<Output>, for example current:Current:Ledger'],
  ])("refuse %s", (_why, ref, message) => {
    expect(problems(ref)).toStrictEqual([message]);
  });

  it("are not used for contract 1, whose refs are unchanged", () => {
    const v1 = { outputs: ["Ledger"], constants: [], derivations: [] };
    expect(checkDeclaredSources({ modelVersion: "1", x: num("Ledger[3].CSV") }, v1)).toStrictEqual([]);
    expect(checkDeclaredSources({ modelVersion: "1", x: num("current:Ledger[3].CSV") }, v1).map((p) => p.message)).toStrictEqual(['output "current:Ledger" is not a declared workbook output']);
  });

  it("are read as the run, the output and its path", () => {
    expect(parseRunOutputRef("current:Ledger[7].CV")).toStrictEqual({ run: "current", name: "Ledger", pathOk: true });
    expect(parseRunOutputRef("rates:101010[2].Index")).toStrictEqual({ run: "rates", name: "101010", pathOk: true });
    expect(parseRunOutputRef("Ledger[7].CV")).toBeNull();
  });

  it("accept exactly the portal's paths after <run>:<Output>", () => {
    for (const ok of ["current:Ledger[7].Income WD%", "rates:CapParRateSelection[0].Segment #", "current:101010[3].Best 10 Years", "current:Ledger", "current:Reg1[0].Bonus", "guaranteed:Ledger[12].GLWB + EIB", "current:MVA[1].Column D", "current:Ledger.a.b"]) {
      expect(parseRunOutputRef(ok)?.pathOk, ok).toBe(true);
    }
    for (const bad of ["current:Ledger[zz]junk", "current:Ledger.a:b", "current:[1]x", "current:Ledger.", "current:Ledger[]", "current:Ledger[-1]", "current:Ledger[1].A\u0007B", "current:Ledger[1].A\nB", "current:Ledger[1].A]B", "current:Ledger[1].A[B", "current:Ledger[1]x"]) {
      expect(parseRunOutputRef(bad)?.pathOk, bad).toBe(false);
    }
  });

  it("are checked in a real model", () => {
    const model = clone(readGolden(runsDir, "small")) as any;
    expect(checkModel(product, "illustrate", model)).toStrictEqual([]);
    model.rows[1].guaranteed.source.ref = "Ledger[1].Value";
    model.rate.source.ref = "current:Rates[0].Rate";
    expect(checkModel(product, "illustrate", model).map((p) => p.path)).toStrictEqual(["$.rate", "$.rows[1].guaranteed"]);
  });
});

describe("a built contract 2 release", () => {
  let out = "";
  let built: BuiltRelease;
  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), "illustrations-runs-release-"));
    built = await buildRelease({ repoRoot: runsRoot, productKey: runsKey, outRoot: out, sourceRepository: SOURCE_REPOSITORY, sourceCommit: "a".repeat(40) });
  });
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it("has schemaVersion 2, runtime contract 2, services after runtime, and runs per operation", () => {
    const text = readFileSync(join(built.dir, "release.json"), "utf8");
    const m = JSON.parse(text) as Record<string, any>;
    expect(Object.keys(m)).toStrictEqual([
      "schemaVersion", "kind", "definitionKey", "clientKey", "productKey", "contractVersion", "runtime", "services", "serviceOrder", "operations",
      "documents", "constants", "derivations", "sourceRepository", "sourceCommit", "files", "releaseId",
    ]);
    expect(m.schemaVersion).toBe(2);
    expect(m.runtime).toStrictEqual({ contract: 2 });
    expect(m.definitionKey).toBe(runsDefinitionKey);
    expect(m.services).toStrictEqual({
      values: { label: "Contract values", workbook: { inputs: ["Premium", "Years", "Scenario"], outputs: ["Ledger"] } },
      rates: { label: "Rates", workbook: { inputs: ["Years"], outputs: ["Rates"] } },
    });
    expect(m.operations).toStrictEqual({
      illustrate: {
        runs: {
          current: { service: "values", label: "Current scenario" },
          guaranteed: { service: "values", label: "Guaranteed scenario" },
          rates: { service: "rates", label: "Rates" },
        },
        runOrder: ["current", "guaranteed", "rates"],
      },
    });
    expect(m.serviceOrder).toStrictEqual(["values", "rates"]);
    expect(Object.keys(m.operations.illustrate)).toStrictEqual(["runs", "runOrder"]);
    expect(Object.keys(m.services.values)).toStrictEqual(["label", "workbook"]);
    expect(Object.keys(m.operations.illustrate.runs.current)).toStrictEqual(["service", "label"]);
    expect(text).toBe(jsonText(m));
  });

  it("has a contract.json version 2 carrying the services and runs", () => {
    const contract = JSON.parse(readFileSync(join(built.dir, "contract.json"), "utf8")) as Record<string, any>;
    expect(Object.keys(contract)).toStrictEqual(["schemaVersion", "definitionKey", "contractVersion", "services", "serviceOrder", "operations", "documents", "constants", "derivations"]);
    expect(contract.schemaVersion).toBe(2);
    expect(contract.services).toStrictEqual(built.manifest.schemaVersion === 2 && built.manifest.services);
    expect(Object.keys(contract.operations.illustrate)).toStrictEqual(["runs", "runOrder", "request", "model"]);
    expect(contract.serviceOrder).toStrictEqual(["values", "rates"]);
    expect(contract.operations.illustrate.runOrder).toStrictEqual(["current", "guaranteed", "rates"]);
    expect(contract).toStrictEqual(JSON.parse(jsonText(contractJson(product))));
  });

  it("verifies, as the folder check and the publisher read it", () => {
    expect(verifyReleaseDir(built.dir)).toStrictEqual([]);
    expect(parseCanonicalReleaseJson(readFileSync(join(built.dir, "release.json"), "utf8")).schemaVersion).toBe(2);
    expect(built.manifest.files.map((f) => f.path)).toStrictEqual(["contract.json", "fixtures/large.json", "fixtures/large.model.json", "fixtures/small.json", "fixtures/small.model.json", "logic.mjs"]);
  });

  it("bundles logic that passes the scan and gives the source's models", async () => {
    const code = await bundleLogic(runsDir);
    expect(scanLogicCode(code)).toStrictEqual([]);
    const bundled = (await loadLogicFromCode(code)) as Logic2;
    expect(bundled.runtimeContract).toBe(2);
    for (const name of cases) {
      const c = loadCase2(runsDir, name, RUNS);
      expect(runCase2(bundled, product, "illustrate", c, preparedOn)).toStrictEqual(runCase2(logic, product, "illustrate", c, preparedOn));
    }
  });

  it("refuses a build whose model differs from the approved one", async () => {
    const { root, productDir } = copyOfSample();
    const path = join(productDir, "fixtures", "large.model.json");
    writeFileSync(path, readFileSync(path, "utf8").replace('"display": "3.75%"', '"display": "3.8%"'));
    await expect(buildRelease({ repoRoot: root, productKey: runsKey, outRoot: join(root, "out"), sourceRepository: "a/b", sourceCommit: null })).rejects.toThrow(/Case large: the bundled logic's model differs/);
  });

  it("changes its release ID when only a run's label changes", async () => {
    const { root, productDir } = copyOfSample();
    const path = join(productDir, "product.ts");
    writeFileSync(path, readFileSync(path, "utf8").replace('label: "Guaranteed scenario"', 'label: "Guaranteed values"'));
    const after = await buildRelease({ repoRoot: root, productKey: runsKey, outRoot: join(root, "out"), sourceRepository: "a/b", sourceCommit: "a".repeat(40) });
    expect(after.manifest.releaseId).not.toBe(built.manifest.releaseId);
    const changedFiles = after.manifest.files.filter((f) => built.manifest.files.find((b) => b.path === f.path)?.sha256 !== f.sha256).map((f) => f.path);
    expect(changedFiles).toStrictEqual(["contract.json"]);
  });

  it.each([
    ["a service's label", (m: any) => (m.services.rates.label = "Rate table"), "release.json and contract.json differ in services"],
    ["a service's inputs", (m: any) => m.services.values.workbook.inputs.pop(), "release.json and contract.json differ in services"],
    ["a run's service", (m: any) => (m.operations.illustrate.runs.rates.service = "values"), "release.json and contract.json differ in operations.illustrate.runs"],
    ["the services missing", (m: any) => delete m.services, "contract.json has services and release.json does not"],
    ["the service order", (m: any) => m.serviceOrder.reverse(), "release.json and contract.json differ in serviceOrder"],
    ["the run order", (m: any) => m.operations.illustrate.runOrder.reverse(), "release.json and contract.json differ in operations.illustrate.runOrder"],
    ["the service order missing", (m: any) => delete m.serviceOrder, "contract.json has serviceOrder and release.json does not"],
  ])("finds a release.json that disagrees with contract.json in %s", (_what, change, message) => {
    const contract = JSON.parse(readFileSync(join(built.dir, "contract.json"), "utf8")) as Record<string, unknown>;
    expect(declarationMismatches(built.manifest, contract)).toStrictEqual([]);
    const m = clone(built.manifest);
    change(m);
    expect(declarationMismatches(m, contract)).toContain(message);
  });

  it("does not depend on the key order of either file", () => {
    const contract = JSON.parse(readFileSync(join(built.dir, "contract.json"), "utf8")) as any;
    const m = clone(built.manifest) as any;
    m.services = { rates: m.services.rates, values: m.services.values };
    const { runs } = contract.operations.illustrate;
    contract.operations.illustrate.runs = { guaranteed: runs.guaranteed, rates: runs.rates, current: runs.current };
    expect(declarationMismatches(m, contract)).toStrictEqual([]);
  });

  it("requires contract.json to carry every operation field release.json declares, and the same schemaVersion", () => {
    const contract = JSON.parse(readFileSync(join(built.dir, "contract.json"), "utf8")) as any;
    const m = clone(built.manifest) as any;
    // A hand-edited release.json with a contract.json stripped to match nothing.
    m.operations.illustrate.runs.rates.service = "values";
    m.operations.illustrate.runs.current.label = "Other label";
    delete contract.operations.illustrate.runs;
    delete contract.operations.illustrate.runOrder;
    contract.schemaVersion = 1;
    expect(declarationMismatches(m, contract)).toStrictEqual([
      "release.json and contract.json differ in schemaVersion",
      "contract.json has no operations.illustrate.runs",
      "contract.json has no operations.illustrate.runOrder",
    ]);
    const noSchemas = JSON.parse(readFileSync(join(built.dir, "contract.json"), "utf8")) as any;
    delete noSchemas.operations.illustrate.model;
    delete noSchemas.schemaVersion;
    expect(declarationMismatches(built.manifest, noSchemas)).toStrictEqual(["contract.json has no schemaVersion", "contract.json has no operations.illustrate.model"]);
  });

  it("finds a contract.json without the service order", () => {
    const contract = JSON.parse(readFileSync(join(built.dir, "contract.json"), "utf8")) as Record<string, unknown>;
    delete contract.serviceOrder;
    expect(declarationMismatches(built.manifest, contract)).toStrictEqual(["contract.json has no serviceOrder"]);
  });

  it("finds a contract.json without the services", () => {
    const contract = JSON.parse(readFileSync(join(built.dir, "contract.json"), "utf8")) as Record<string, unknown>;
    delete contract.services;
    expect(declarationMismatches(built.manifest, contract)).toStrictEqual(["contract.json has no services"]);
  });

  describe("release.json's version rules", () => {
    it.each([
      ["schemaVersion 2 with runtime contract 1", (m: any) => (m.runtime.contract = 1), "release.json: schemaVersion 2 requires runtime.contract 2 (is 1)"],
      ["schemaVersion 1 with runtime contract 2", (m: any) => (m.schemaVersion = 1), "release.json: schemaVersion 1 requires runtime.contract 1 (is 2)"],
      ["schemaVersion 1 with services", (m: any) => ((m.schemaVersion = 1), (m.runtime.contract = 1)), "release.json: services is not allowed with schemaVersion 1"],
      ["schemaVersion 2 without services", (m: any) => delete m.services, "release.json: schemaVersion 2 requires services"],
      ["schemaVersion 3", (m: any) => (m.schemaVersion = 3), "release.json: schemaVersion must be 1 or 2 (is 3)"],
      ["a version 2 operation with a workbook", (m: any) => (m.operations.illustrate.workbook = { inputs: ["A"], outputs: ["B"] }), "release.json: operation illustrate must have exactly runs and runOrder, then responseData when the release returns model values (schemaVersion 2)"],
      ["serviceOrder missing", (m: any) => delete m.serviceOrder, "release.json: serviceOrder is missing"],
      ["serviceOrder not a list", (m: any) => (m.serviceOrder = "values,rates"), "release.json: serviceOrder must be a list of names"],
      ["serviceOrder with a number", (m: any) => (m.serviceOrder = ["values", 2]), "release.json: serviceOrder[1] must be text (is 2)"],
      ["serviceOrder with a name twice", (m: any) => (m.serviceOrder = ["values", "rates", "values"]), 'release.json: serviceOrder names "values" twice'],
      ["serviceOrder without a service", (m: any) => (m.serviceOrder = ["values"]), 'release.json: serviceOrder does not name "rates"'],
      ["serviceOrder naming an unknown service", (m: any) => m.serviceOrder.push("prices"), 'release.json: serviceOrder names "prices", which is not declared'],
      ["runOrder missing", (m: any) => delete m.operations.illustrate.runOrder, "release.json: operation illustrate: runOrder is missing"],
      ["runOrder with a number", (m: any) => (m.operations.illustrate.runOrder = ["current", "guaranteed", 3]), "release.json: operation illustrate: runOrder[2] must be text (is 3)"],
      ["runOrder with a name twice", (m: any) => m.operations.illustrate.runOrder.push("current"), 'release.json: operation illustrate: runOrder names "current" twice'],
      ["runOrder without a run", (m: any) => m.operations.illustrate.runOrder.pop(), 'release.json: operation illustrate: runOrder does not name "rates"'],
      ["runOrder naming an unknown run", (m: any) => (m.operations.illustrate.runOrder = ["current", "guaranteed", "stress"]), 'release.json: operation illustrate: runOrder names "stress", which is not declared'],
      ["an extra key on a service", (m: any) => (m.services.rates.url = "https://example.com"), 'release.json: service rates has an unknown key "url"'],
      ["an extra key on a service's workbook", (m: any) => (m.services.values.workbook.note = "x"), 'release.json: service values: workbook has an unknown key "note"'],
      ["an extra key on a run", (m: any) => (m.operations.illustrate.runs.rates.note = "x"), 'release.json: operation illustrate: run rates has an unknown key "note"'],
      ["an extra top-level key", (m: any) => (m.notes = "x"), 'release.json has an unknown key "notes"'],
      ["a missing top-level key", (m: any) => delete m.files, 'release.json is missing "files"'],
      ["schemaVersion 1 with serviceOrder", (m: any) => {
        m.schemaVersion = 1;
        m.runtime.contract = 1;
        delete m.services;
        m.operations = { illustrate: { workbook: { inputs: ["A"], outputs: ["B"] } } };
      }, "release.json: serviceOrder is not allowed with schemaVersion 1"],
      ["schemaVersion 1 with a runOrder", (m: any) => {
        m.schemaVersion = 1;
        m.runtime.contract = 1;
        delete m.services;
        delete m.serviceOrder;
        m.operations = { illustrate: { workbook: { inputs: ["A"], outputs: ["B"] }, runOrder: ["current"] } };
      }, "release.json: operation illustrate must have exactly workbook, then outputNames when the release renames outputs, then responseData when it returns model values (schemaVersion 1)"],
      ["a run naming an unknown service", (m: any) => (m.operations.illustrate.runs.rates.service = "prices"), 'release.json: operation illustrate: run rates names service "prices", which is not declared'],
      ["an unused service", (m: any) => (m.services.spare = { label: "Spare", workbook: { inputs: ["A"], outputs: ["B"] } }), "release.json: service spare is not used by any run"],
      ["a label too long", (m: any) => (m.services.values.label = "v".repeat(61)), "release.json: service values: label must be at most 60 characters (has 61 UTF-16 code units)"],
      ["five runs", (m: any) => { for (const r of ["a", "b"]) m.operations.illustrate.runs[r] = { service: "rates", label: r }; }, "release.json: operation illustrate: at most 4 runs are allowed (has 5)"],
    ])("refuse %s, in the folder check and the publisher", (_why, change, message) => {
      const m = clone(built.manifest) as any;
      expect(manifestVersionProblems(m)).toStrictEqual([]);
      change(m);
      expect(manifestVersionProblems(m)).toContain(message);
      expect(() => canonicalManifest(m)).toThrow();
    });

    it("keep the publisher's canonical form exact, including the order of services and runs", () => {
      const m = clone(built.manifest) as any;
      expect(jsonText(canonicalManifest(m))).toBe(readFileSync(join(built.dir, "release.json"), "utf8"));
      // Keys read back in another order: the lists still give the order, and
      // the canonical copy follows them, so the file is not canonical.
      const { runs } = m.operations.illustrate;
      const keysMoved = clone(m);
      keysMoved.operations.illustrate.runs = { rates: runs.rates, current: runs.current, guaranteed: runs.guaranteed };
      keysMoved.services = { rates: m.services.rates, values: m.services.values };
      expect(jsonText(canonicalManifest(keysMoved))).toBe(readFileSync(join(built.dir, "release.json"), "utf8"));
      expect(() => parseCanonicalReleaseJson(jsonText(keysMoved))).toThrow(/not in canonical form/);
      // Another declared order, with the objects written in it, is canonical.
      const reordered = clone(keysMoved);
      reordered.serviceOrder = ["rates", "values"];
      reordered.operations.illustrate.runOrder = ["rates", "current", "guaranteed"];
      expect(jsonText(canonicalManifest(reordered))).toBe(jsonText(reordered));
      const { services, ...rest } = m;
      const servicesLast = { ...rest, services };
      expect(() => parseCanonicalReleaseJson(jsonText(servicesLast))).toThrow(/not in canonical form/);
      const runKeys = clone(m);
      runKeys.operations.illustrate.runs.current = { label: "Current scenario", service: "values" };
      expect(() => parseCanonicalReleaseJson(jsonText(runKeys))).toThrow(/not in canonical form/);
      const extra = clone(m);
      extra.operations.illustrate.runs.current.note = "x";
      expect(() => canonicalManifest(extra)).toThrow(/run current has an unknown key "note"/);
    });

    it("are reported by the folder check of a changed release.json", () => {
      const dir = mkdtempSync(join(tmpdir(), "illustrations-runs-verify-"));
      copies.push(dir);
      const target = join(dir, built.manifest.releaseId);
      cpSync(built.dir, target, { recursive: true });
      const m = clone(built.manifest) as any;
      m.runtime.contract = 1;
      writeFileSync(join(target, "release.json"), jsonText(m));
      expect(verifyReleaseDir(target)).toStrictEqual(["release.json: schemaVersion 2 requires runtime.contract 2 (is 1)"]);
    });
  });
});
