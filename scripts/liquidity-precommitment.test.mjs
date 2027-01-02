import assert from "node:assert/strict";
import test from "node:test";
import {
  build13WeekLiquidityProjection,
  evaluatePreCommitmentGate,
} from "../src/lib/finance/liquidity-precommitment.ts";

function makeRow(m, openingCash, closingCash, overrides = {}) {
  return {
    m,
    revenue: 10,
    cogs: 5,
    grossProfit: 5,
    opex: 2,
    purchases: 4,
    depreciation: 0.5,
    ebitda: 3,
    ebit: 2.5,
    tax: 0,
    netProfit: 2.5,
    salesCollections: 12,
    supplierPayments: 4.33,
    operatingCashFlow: 5.67,
    capex: 1,
    investingCashFlow: -1,
    funding: 0,
    equityFunding: 0,
    debtDraw: 0,
    grantFunding: 0,
    financingCashFlow: 0,
    openingCash,
    closingCash,
    receivables: 2,
    inventory: 3,
    fixedAssetsNet: 10,
    payables: 1,
    debt: 0,
    equity: 10,
    retainedEarnings: 2,
    gstOutput: 0,
    gstInput: 0,
    gstSettlement: 0,
    gstNetPayable: 0,
    totalAssets: 15,
    totalLiabilitiesEquity: 15,
    balanceCheck: 0,
    ...overrides,
  };
}

test("build13WeekLiquidityProjection produces 13 modeled weeks with accurate status thresholds", () => {
  const rows = [
    makeRow(1, 20, 12),
    makeRow(2, 12, 6),
    makeRow(3, 6, -2),
    makeRow(4, -2, -4),
  ];

  const projection = build13WeekLiquidityProjection(rows, 10);
  assert.equal(projection.basis, "APPROVED_PLAN_MODEL_INTERPOLATION");
  assert.equal(projection.isAccountingActual, false);
  assert.equal(projection.weeks.length, 13);
  assert.equal(projection.weeks[0].label, "W1");
  assert.equal(projection.weeks[0].planMonth, 1);
  assert.equal(projection.weeks[0].projectedCashLakh, 18);
  assert.equal(projection.weeks[0].status, "SAFE");
  assert.equal(projection.weeks[4].planMonth, 2);
  assert.equal(projection.weeks[7].status, "WATCH");
  assert.equal(projection.weeks[11].status, "BREACH");
  assert.equal(projection.weeks[12].planMonth, 4);
  assert.equal(projection.minProjectedCashLakh, -2.5);
  assert.equal(projection.breachWeeksCount, 2);
});

test("build13WeekLiquidityProjection handles empty accounting rows cleanly", () => {
  const projection = build13WeekLiquidityProjection([], 10);
  assert.deepEqual(projection.weeks, []);
  assert.equal(projection.minProjectedCashLakh, 0);
  assert.equal(projection.breachWeeksCount, 0);
});

test("evaluatePreCommitmentGate returns INVALID for bad amount or target month", () => {
  const baseRows = [makeRow(1, 30, 25), makeRow(2, 25, 22)];
  const stressRows = [makeRow(1, 30, 15), makeRow(2, 15, 10)];

  assert.equal(
    evaluatePreCommitmentGate({ amountLakh: 0, targetMonth: 1, baseRows, stressRows, cashFloorLakh: 5 }).verdict,
    "INVALID",
  );
  assert.equal(
    evaluatePreCommitmentGate({ amountLakh: -3, targetMonth: 1, baseRows, stressRows, cashFloorLakh: 5 }).verdict,
    "INVALID",
  );
  assert.equal(
    evaluatePreCommitmentGate({ amountLakh: 2, targetMonth: 3, baseRows, stressRows, cashFloorLakh: 5 }).verdict,
    "INVALID",
  );
  assert.equal(
    evaluatePreCommitmentGate({ amountLakh: 2, targetMonth: 1.5, baseRows, stressRows, cashFloorLakh: 5 }).verdict,
    "INVALID",
  );
});

test("evaluatePreCommitmentGate returns PASS when Base stays above floor and Stress stays non-negative", () => {
  const baseRows = [makeRow(1, 30, 25), makeRow(2, 25, 20)];
  const stressRows = [makeRow(1, 30, 15), makeRow(2, 15, 10)];

  const result = evaluatePreCommitmentGate({
    amountLakh: 5,
    targetMonth: 1,
    baseRows,
    stressRows,
    cashFloorLakh: 10,
    liveCanonicalCashLakh: 10,
  });
  assert.equal(result.verdict, "PASS");
  assert.equal(result.baseTroughBeforeLakh, 20);
  assert.equal(result.baseTroughAfterLakh, 15);
  assert.equal(result.stressTroughAfterLakh, 5);
  assert.equal(result.liveCashCoveragePct, 200);
  assert.equal(result.advisoryOnly, true);
});

test("evaluatePreCommitmentGate returns WARN when Base dips below floor or Stress goes negative", () => {
  const baseRows = [makeRow(1, 30, 25), makeRow(2, 25, 14)];
  const stressRows = [makeRow(1, 30, 12), makeRow(2, 12, 8)];

  const floorWarn = evaluatePreCommitmentGate({
    amountLakh: 6,
    targetMonth: 1,
    baseRows,
    stressRows,
    cashFloorLakh: 10,
  });
  assert.equal(floorWarn.verdict, "WARN");
  assert.equal(floorWarn.baseTroughAfterLakh, 8);

  const stressWarn = evaluatePreCommitmentGate({
    amountLakh: 9,
    targetMonth: 2,
    baseRows: [makeRow(1, 30, 25), makeRow(2, 25, 25)],
    stressRows,
    cashFloorLakh: 10,
  });
  assert.equal(stressWarn.verdict, "WARN");
  assert.equal(stressWarn.stressTroughAfterLakh, -1);
});

test("evaluatePreCommitmentGate returns BLOCK when Base trough goes negative or commitment exceeds live cash", () => {
  const baseRows = [makeRow(1, 30, 20), makeRow(2, 20, 10)];
  const stressRows = [makeRow(1, 30, 15), makeRow(2, 15, 5)];

  const troughBlock = evaluatePreCommitmentGate({
    amountLakh: 12,
    targetMonth: 1,
    baseRows,
    stressRows,
    cashFloorLakh: 5,
  });
  assert.equal(troughBlock.verdict, "BLOCK");
  assert.equal(troughBlock.baseTroughAfterLakh, -2);

  const liveCashBlock = evaluatePreCommitmentGate({
    amountLakh: 5,
    targetMonth: 1,
    baseRows,
    stressRows,
    cashFloorLakh: 2,
    liveCanonicalCashLakh: 3,
  });
  assert.equal(liveCashBlock.verdict, "BLOCK");
  assert.match(liveCashBlock.reason, /exceeds live verified canonical cash/i);
  assert.equal(liveCashBlock.liveCashCoveragePct, 60);
});
