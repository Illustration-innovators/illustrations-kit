/* Helpers for writing a product's review.ts (src/review.ts;
   docs/WORKBENCH.md). They build plain review inputs and conditions, so
   what a product writes with them is exactly what it could write by hand:
   review.json is the same, and the build checks it the same way.

   Build-time only, like review.ts: never imported by mapping code. */

import type { Condition, ReviewInput, Scalar } from "./review.ts";

/** { field, in: values }: the field holds one of the values. */
export const fieldIn = (field: string, values: readonly Scalar[]): Condition => ({ field, in: [...values] });

/** A select's options from a list of values (a schema enum's, less any
 *  it should not offer, such as "" or null), each labelled by `labels` or
 *  else by its value as text. */
export function selectOptions<V extends Scalar>(values: readonly V[], labels: Partial<Record<string, string>> = {}): { value: V; label: string }[] {
  return values.map((value) => ({ value, label: labels[String(value)] ?? String(value) }));
}

/** The four fields of a person in the "<prefix>_<Field>" convention. */
export const PERSON_FIELDS = ["FirstName", "LastName", "DOB", "Gender"] as const;
export type PersonField = (typeof PERSON_FIELDS)[number];

const PERSON_LABELS: Record<PersonField, string> = { FirstName: "first name", LastName: "last name", DOB: "date of birth", Gender: "gender" };
const PERSON_CONTROLS: Record<PersonField, ReviewInput["control"]> = { FirstName: "text", LastName: "text", DOB: "date", Gender: "select" };

/** A person's inputs, `<prefix>_FirstName`, `_LastName`, `_DOB` and
 *  `_Gender`, in that order, labelled "<label> first name" and so on.
 *  - `showWhen` applies to every field except those in `alwaysShown` (an
 *    owner's name, shown for every owner type);
 *  - `samples` gives the value the review tool fills in when a change
 *    shows the field while it is empty: every field `showWhen` can reveal
 *    needs one that prepare accepts (the build's revealProblems);
 *  - `genders` are the gender select's options (a schema enum with "" or
 *    null cannot be offered as it is). */
export function personInputs(
  prefix: string,
  options: {
    section: string;
    label: string;
    genders: { value: Scalar; label: string }[];
    showWhen?: Condition;
    alwaysShown?: readonly PersonField[];
    samples?: Partial<Record<PersonField, Scalar>>;
    help?: Partial<Record<PersonField, string>>;
  },
): ReviewInput[] {
  return PERSON_FIELDS.map((f): ReviewInput => {
    const input: ReviewInput = { field: `${prefix}_${f}`, section: options.section, control: PERSON_CONTROLS[f], label: `${options.label} ${PERSON_LABELS[f]}` };
    if (options.help?.[f] !== undefined) input.help = options.help[f];
    if (f === "Gender") input.options = options.genders;
    if (options.samples?.[f] !== undefined) input.sample = options.samples[f];
    if (options.showWhen && !options.alwaysShown?.includes(f)) input.showWhen = options.showWhen;
    return input;
  });
}
