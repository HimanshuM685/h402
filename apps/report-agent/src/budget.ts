// Per-job spend planning: never commit to a paid call that would push total input spend above the job budget.
export type PlannedCall = { id: string; maxPriceUsd: number; required: boolean };
export type BudgetPlan = {
  revenueUsd: number;
  inferenceReserveUsd: number;
  jobBudgetUsd: number;
  calls: PlannedCall[];
  plannedSpendUsd: number;
  remainingUsd: number;
};

/** Cap on what the agent may spend on paid inputs for one job (revenue minus inference reserve). */
export function jobBudgetUsd(revenueUsd: number, inferenceReserveUsd: number): number {
  if (!(revenueUsd > 0)) throw new Error("revenue must be positive");
  if (!(inferenceReserveUsd >= 0)) throw new Error("inference reserve must be non-negative");
  const budget = +(revenueUsd - inferenceReserveUsd).toFixed(6);
  if (budget <= 0) throw new Error("job budget is empty after inference reserve");
  return budget;
}

/**
 * Pick a prefix of `candidates` (in order) that fits under `budgetUsd`.
 * Required calls that do not fit cause a hard fail (call before any payment).
 * Optional calls are skipped when they would overflow.
 */
export function planCalls(budgetUsd: number, candidates: PlannedCall[]): { calls: PlannedCall[]; plannedSpendUsd: number; skipped: PlannedCall[] } {
  if (!(budgetUsd > 0)) throw new Error("budget must be positive");
  const calls: PlannedCall[] = [];
  const skipped: PlannedCall[] = [];
  let spent = 0;
  for (const c of candidates) {
    if (!(c.maxPriceUsd > 0) || !Number.isFinite(c.maxPriceUsd)) throw new Error(`bad max price for ${c.id}`);
    const next = +(spent + c.maxPriceUsd).toFixed(6);
    if (next <= budgetUsd) {
      calls.push(c);
      spent = next;
    } else if (c.required) {
      throw new Error(`required call ${c.id} at $${c.maxPriceUsd} does not fit remaining $${+(budgetUsd - spent).toFixed(6)} of job budget $${budgetUsd}`);
    } else {
      skipped.push(c);
    }
  }
  return { calls, plannedSpendUsd: spent, skipped };
}

/** After a settled call, shrink remaining budget by the actual charge (never the max). */
export function remainingAfter(budgetUsd: number, spentUsd: number): number {
  const left = +(budgetUsd - spentUsd).toFixed(6);
  if (left < 0) throw new Error(`spend $${spentUsd} exceeded job budget $${budgetUsd}`);
  return left;
}

export function buildPlan(opts: {
  revenueUsd: number;
  inferenceReserveUsd: number;
  candidates: PlannedCall[];
}): BudgetPlan {
  const jobBudget = jobBudgetUsd(opts.revenueUsd, opts.inferenceReserveUsd);
  const { calls, plannedSpendUsd } = planCalls(jobBudget, opts.candidates);
  return {
    revenueUsd: opts.revenueUsd,
    inferenceReserveUsd: opts.inferenceReserveUsd,
    jobBudgetUsd: jobBudget,
    calls,
    plannedSpendUsd,
    remainingUsd: +(jobBudget - plannedSpendUsd).toFixed(6),
  };
}
