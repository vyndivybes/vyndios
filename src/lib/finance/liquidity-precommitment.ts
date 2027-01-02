import type { AccountingRow } from "@/lib/finance/accounting";

export type LiquidityWeekStatus = "SAFE" | "WATCH" | "BREACH";

export type LiquidityWeekRow = {
  week: number;
  label: string;
  planMonth: number;
  inflowsLakh: number;
  outflowsLakh: number;
  fundingLakh: number;
  projectedCashLakh: number;
  status: LiquidityWeekStatus;
};

export type LiquidityProjection = {
  basis: "APPROVED_PLAN_MODEL_INTERPOLATION";
  isAccountingActual: false;
  weeks: LiquidityWeekRow[];
  minProjectedCashLakh: number;
  breachWeeksCount: number;
};

export type PreCommitmentVerdict = "INVALID" | "PASS" | "WARN" | "BLOCK";

export type PreCommitmentInput = {
  amountLakh: number;
  targetMonth: number;
  baseRows: readonly AccountingRow[];
  stressRows: readonly AccountingRow[];
  cashFloorLakh: number;
  liveCanonicalCashLakh?: number | null;
};

export type PreCommitmentResult = {
  verdict: PreCommitmentVerdict;
  reason: string;
  baseTroughBeforeLakh: number;
  baseTroughAfterLakh: number;
  stressTroughBeforeLakh: number;
  stressTroughAfterLakh: number;
  cashFloorLakh: number;
  liveCashCoveragePct: number | null;
  advisoryOnly: true;
};

const WEEKS_PER_MONTH_AVG = 4.33;
const TOTAL_WEEKS = 13;

function minClosingCash(rows: readonly AccountingRow[], targetMonth: number): number {
  const scoped = rows.filter((row) => row.m >= targetMonth);
  const source = scoped.length > 0 ? scoped : rows;
  if (source.length === 0) return 0;
  return source.reduce((min, row) => Math.min(min, row.closingCash), source[0].closingCash);
}

/**
 * Interpolates a 13-week rolling liquidity runway from the approved 36-month
 * accounting projection (M1..M4). Explicitly marked as modeled intent, never
 * posted accounting actuals.
 */
export function build13WeekLiquidityProjection(
  accountingRows: readonly AccountingRow[],
  cashFloorLakh: number,
): LiquidityProjection {
  if (!accountingRows.length) {
    return {
      basis: "APPROVED_PLAN_MODEL_INTERPOLATION",
      isAccountingActual: false,
      weeks: [],
      minProjectedCashLakh: 0,
      breachWeeksCount: 0,
    };
  }

  const floor = Number.isFinite(cashFloorLakh) ? cashFloorLakh : 0;
  const weeks: LiquidityWeekRow[] = [];

  for (let week = 1; week <= TOTAL_WEEKS; week += 1) {
    // 4 weeks/month across M1..M3, week 13 rolls into M4 (clamped if fewer rows exist).
    const monthIndex = Math.min(accountingRows.length - 1, Math.floor((week - 1) / 4));
    const weekInMonth = ((week - 1) % 4) + 1;
    const row = accountingRows[monthIndex];
    const progress = weekInMonth / 4;
    const projectedCashLakh = row.openingCash + (row.closingCash - row.openingCash) * progress;
    const inflowsLakh = row.salesCollections / WEEKS_PER_MONTH_AVG;
    const outflowsLakh =
      (row.supplierPayments + row.opex + row.capex + row.gstSettlement) / WEEKS_PER_MONTH_AVG;
    const fundingLakh = row.financingCashFlow / WEEKS_PER_MONTH_AVG;
    const status: LiquidityWeekStatus =
      projectedCashLakh < 0 ? "BREACH" : projectedCashLakh < floor ? "WATCH" : "SAFE";

    weeks.push({
      week,
      label: `W${week}`,
      planMonth: row.m,
      inflowsLakh,
      outflowsLakh,
      fundingLakh,
      projectedCashLakh,
      status,
    });
  }

  const minProjectedCashLakh = weeks.reduce(
    (min, item) => Math.min(min, item.projectedCashLakh),
    weeks[0].projectedCashLakh,
  );
  const breachWeeksCount = weeks.filter((item) => item.status === "BREACH").length;

  return {
    basis: "APPROVED_PLAN_MODEL_INTERPOLATION",
    isAccountingActual: false,
    weeks,
    minProjectedCashLakh,
    breachWeeksCount,
  };
}

/**
 * Aladdin-style advisory pre-commitment liquidity gate. Evaluates a proposed
 * cash commitment against Base/Stress modeled troughs, management cash floor,
 * and optional live canonical closing cash without mutating any ledger.
 */
export function evaluatePreCommitmentGate(input: PreCommitmentInput): PreCommitmentResult {
  const cashFloorLakh = Number.isFinite(input.cashFloorLakh) ? input.cashFloorLakh : 0;
  const baseTroughBeforeLakh = minClosingCash(input.baseRows, input.targetMonth);
  const stressTroughBeforeLakh = minClosingCash(input.stressRows, input.targetMonth);

  const liveCash =
    input.liveCanonicalCashLakh != null && Number.isFinite(input.liveCanonicalCashLakh)
      ? input.liveCanonicalCashLakh
      : null;

  if (
    !Number.isFinite(input.amountLakh) ||
    input.amountLakh <= 0 ||
    !Number.isInteger(input.targetMonth) ||
    input.targetMonth < 1 ||
    input.targetMonth > input.baseRows.length
  ) {
    return {
      verdict: "INVALID",
      reason: "Enter a positive commitment amount (₹ lakh) and valid target month within the approved plan horizon.",
      baseTroughBeforeLakh,
      baseTroughAfterLakh: baseTroughBeforeLakh,
      stressTroughBeforeLakh,
      stressTroughAfterLakh: stressTroughBeforeLakh,
      cashFloorLakh,
      liveCashCoveragePct: null,
      advisoryOnly: true,
    };
  }

  const baseTroughAfterLakh = baseTroughBeforeLakh - input.amountLakh;
  const stressTroughAfterLakh = stressTroughBeforeLakh - input.amountLakh;
  const liveCashCoveragePct =
    liveCash !== null ? Math.max(0, (liveCash / input.amountLakh) * 100) : null;

  if (baseTroughAfterLakh < 0) {
    return {
      verdict: "BLOCK",
      reason: `Commitment pushes the modeled Base cash trough negative (₹${baseTroughAfterLakh.toFixed(2)}L) from M${input.targetMonth} onward.`,
      baseTroughBeforeLakh,
      baseTroughAfterLakh,
      stressTroughBeforeLakh,
      stressTroughAfterLakh,
      cashFloorLakh,
      liveCashCoveragePct,
      advisoryOnly: true,
    };
  }

  if (liveCash !== null && input.amountLakh > liveCash) {
    return {
      verdict: "BLOCK",
      reason: `Commitment (₹${input.amountLakh.toFixed(2)}L) exceeds live verified canonical cash (₹${liveCash.toFixed(2)}L).`,
      baseTroughBeforeLakh,
      baseTroughAfterLakh,
      stressTroughBeforeLakh,
      stressTroughAfterLakh,
      cashFloorLakh,
      liveCashCoveragePct,
      advisoryOnly: true,
    };
  }

  if (baseTroughAfterLakh < cashFloorLakh || stressTroughAfterLakh < 0) {
    const details: string[] = [];
    if (baseTroughAfterLakh < cashFloorLakh) {
      details.push(
        `Base trough (₹${baseTroughAfterLakh.toFixed(2)}L) drops below management floor (₹${cashFloorLakh.toFixed(2)}L)`,
      );
    }
    if (stressTroughAfterLakh < 0) {
      details.push(`Stress trough goes negative (₹${stressTroughAfterLakh.toFixed(2)}L)`);
    }
    return {
      verdict: "WARN",
      reason: `${details.join("; ")}. Require explicit founder funding confirmation before commitment.`,
      baseTroughBeforeLakh,
      baseTroughAfterLakh,
      stressTroughBeforeLakh,
      stressTroughAfterLakh,
      cashFloorLakh,
      liveCashCoveragePct,
      advisoryOnly: true,
    };
  }

  return {
    verdict: "PASS",
    reason: `Base trough (₹${baseTroughAfterLakh.toFixed(2)}L) remains at or above the ₹${cashFloorLakh.toFixed(2)}L floor and Stress trough stays non-negative (₹${stressTroughAfterLakh.toFixed(2)}L).`,
    baseTroughBeforeLakh,
    baseTroughAfterLakh,
    stressTroughBeforeLakh,
    stressTroughAfterLakh,
    cashFloorLakh,
    liveCashCoveragePct,
    advisoryOnly: true,
  };
}
