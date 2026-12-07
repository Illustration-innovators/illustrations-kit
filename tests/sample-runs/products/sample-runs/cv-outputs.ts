/* The sample contract 2 product's cv outputs: each run's answer read and
   checked (as a product's cv-outputs.ts). */

import type { Answer } from "@illustrata/illustrations-kit/types";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function ledger(answers: Record<string, Answer>, run: "current" | "guaranteed"): { Year: number; Value: number }[] {
  const rows = answers[run]?.outputs.Ledger;
  if (!Array.isArray(rows) || rows.length === 0) throw new Error(`${run}: Ledger must be a list of rows`);
  return rows.map((row, i) => {
    if (!isObject(row) || typeof row.Year !== "number" || typeof row.Value !== "number") throw new Error(`${run}: Ledger[${i}] needs numbers Year and Value`);
    return { Year: row.Year, Value: row.Value };
  });
}

export function rate(answers: Record<string, Answer>): number {
  const rates = answers.rates?.outputs.Rates;
  if (!Array.isArray(rates) || !isObject(rates[0]) || typeof rates[0].Rate !== "number") throw new Error("rates: Rates[0].Rate must be a number");
  return rates[0].Rate;
}
