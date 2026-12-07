/* What a product's tests and tools use from the kit: saved cases, the
   release build and its checks, printing and reading the pages, and the
   repository's root. No test runner is loaded here; the design-mode suite,
   which registers tests, is @illustrata/illustrations-kit/testing/design.

   Not for mapping code: the build refuses a logic.mjs that reaches it. */

export { findProjectRoot } from "./root.ts";

export {
  answersFor, contextsFor, declaredRuns, jsonText, listCases, loadCase, loadCase2, loadPreparedOn, readGolden, runCase, runCase2, runDesignCase, runSavedCase,
  type CaseResult, type CaseResult2, type FixtureCase, type FixtureCase2, type SavedAnswer,
} from "./fixtures.ts";
export { collectNums, checkDeclaredSources, findUnsourced, type CheckProblem } from "./checks.ts";
export { validateSchema, type SchemaProblem } from "./schema.ts";
export {
  buildRelease, bundleLogic, checkModel, checkProduct, loadLogicFromCode, loadProduct, loadSourceLogic, numsOf, productDirFor, scanLogicCode, scanTypst, verifyReleaseDir,
  type BuiltRelease, type ReleaseManifest,
} from "./release.ts";
export {
  caseModelText, checkGlyphs, documentOf, layoutMarks, MODEL_ARGUMENT_LIMIT, modelArgument, pagesPath, pdfText, pdfTextItems, printCaseBytes, printModel, printModelBytes,
  readsModelFile, reviewElementProblems, reviewElements, typstVersion, widthMarks,
  type DocumentRef, type LayoutMark, type ReviewElement, type TextItem, type WidthMark,
} from "./print.ts";
export { commonCodePoints, fontCodePoints, toRanges } from "./fonts.ts";

/** A deep copy, for tests that change a fixture. */
export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
