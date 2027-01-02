import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { Kpi, Panel } from "@/components/kpi";
import { FinanceVisual } from "@/components/finance-visual";
import { buildModelWithInputs, totals, type ScenarioId } from "@/lib/finance/model";
import { accountingTotals, buildAccountingModel } from "@/lib/finance/accounting";
import {
  build13WeekLiquidityProjection,
  evaluatePreCommitmentGate,
} from "@/lib/finance/liquidity-precommitment";
import { listCanonicalCashAuthority } from "@/lib/finance-governance-authority";
import { getPurchaseExecutionData } from "@/lib/procure-to-pay-authority";
import { getOperatingPlanState, type OperatingPlanSnapshot } from "@/lib/operating-plan-authority";

export const Route = createFileRoute("/command/financial-cockpit")({ component: FinancialCockpit });

const money = (n: number, digits = 1) => `₹${n.toFixed(digits)}L`;
const scenarios: { id: ScenarioId; label: string }[] = [
  { id: "base", label: "Base" },
  { id: "delayed", label: "Delayed" },
  { id: "stress", label: "Stress" },
];

function FinancialCockpit() {
  const [state, setState] = useState<{
    status: "loading" | "ready" | "error";
    approvedPlan: OperatingPlanSnapshot | null;
    error?: string;
  }>({ status: "loading", approvedPlan: null });
  useEffect(() => {
    let active = true;
    void getOperatingPlanState()
      .then((result) => {
        if (active) setState({ status: "ready", approvedPlan: result.approved ?? null });
      })
      .catch((error) => {
        if (active) setState({ status: "error", approvedPlan: null, error: error instanceof Error ? error.message : "Finance evidence unavailable" });
      });
    return () => { active = false; };
  }, []);
  if (state.status === "loading") return (
    <section data-route-readiness="loading" className="space-y-3">
      <h1 className="font-display text-4xl">Consolidated Finance</h1>
      <p className="text-sm text-muted">Loading the approved plan…</p>
    </section>
  );
  if (state.status === "error") return (
    <section data-route-readiness="error" role="alert" className="space-y-3">
      <h1 className="font-display text-4xl">Consolidated Finance</h1>
      <p className="text-sm text-warn">Canonical finance evidence unavailable: {state.error}</p>
    </section>
  );
  return <section data-route-readiness="ready">
    {state.approvedPlan ? <FinancialCockpitReady approvedPlan={state.approvedPlan} /> : <FinancialCockpitBlocked />}
  </section>;
}

function FinancialCockpitBlocked() {
  return <div className="space-y-6">
    <header className="border-b border-border pb-6"><p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-green">Finance · governed readiness</p><h1 className="mt-2 text-4xl font-bold text-accent">Consolidated Finance</h1></header>
    <Panel title="Finance cockpit blocked" kicker="Governance prerequisite">
      <div className="space-y-3 text-sm leading-6 text-muted">
        <p>Consolidated Finance requires an approved Integrated Operating Plan.</p>
        <p>This is a controlled readiness state, not a server failure. Financial scenarios remain disabled until the plan is approved.</p>
        <Link to="/command/planning" className="inline-flex rounded-lg bg-accent px-4 py-2.5 font-semibold text-bg">Open Integrated Planning</Link>
      </div>
    </Panel>
  </div>;
}

type FinanceTab = "overview" | "liquidity" | "books" | "audit";

const FINANCE_WORKSPACE_TABS: readonly { id: FinanceTab; label: string }[] = [
  { id: "overview", label: "Overview & Model" },
  { id: "liquidity", label: "13-Week Cash & Pre-Commitment" },
  { id: "books", label: "Transactions & Books" },
  { id: "audit", label: "Audit & Governance" },
];

type LiveExposureState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; error: string }
  | { status: "ready"; liveCanonicalCashLakh: number | null; liveCashMonth: number; openCommittedPoLakh: number; openPoCount: number };

function FinancialCockpitReady({ approvedPlan }: { approvedPlan: OperatingPlanSnapshot }) {
  const [activeTab, setActiveTab] = useState<FinanceTab>("overview");
  const [scenario, setScenario] = useState<ScenarioId>(approvedPlan.scenario);
  const [drawStandby, setDrawStandby] = useState(Boolean(approvedPlan.drawStandby));
  const [commitmentAmountLakh, setCommitmentAmountLakh] = useState("5");
  const [commitmentMonth, setCommitmentMonth] = useState("1");
  const [liveExposure, setLiveExposure] = useState<LiveExposureState>({ status: "idle" });
  const finance = approvedPlan.finance;
  const accounting = approvedPlan.accounting;

  const rows = useMemo(() => buildModelWithInputs(scenario, drawStandby, finance), [scenario, drawStandby, finance]);
  const stressRows = useMemo(() => buildModelWithInputs("stress", drawStandby, finance), [drawStandby, finance]);
  const accountingRows = useMemo(() => buildAccountingModel(rows, accounting), [rows, accounting]);
  const stressAccountingRows = useMemo(() => buildAccountingModel(stressRows, accounting), [stressRows, accounting]);
  const t = totals(rows);
  const at = accountingTotals(accountingRows);
  const last = rows.at(-1)!;
  const grossProfit = at.grossProfit;
  const totalCogs = at.cogs;
  const totalCapex = at.investingCashFlow * -1;
  const totalInventoryBuy = at.purchases;
  const runwayIndex = accountingRows.findIndex((r) => r.closingCash < 0);
  const runway = runwayIndex < 0 ? accountingRows.length : runwayIndex;
  const breakEven = accountingRows.find((r) => r.ebitda >= 0)?.m ?? null;
  const troughRow = accountingRows.reduce((min, r) => (r.closingCash < min.closingCash ? r : min), accountingRows[0]);
  const stressTrough = stressAccountingRows.reduce((min, r) => (r.closingCash < min.closingCash ? r : min), stressAccountingRows[0]);
  const cashFloor = finance.operatingPlan?.cashFloorLakh ?? 0;
  const fundingBuffer = Math.max(0, cashFloor - troughRow.closingCash);
  const operatingOutflow = at.opex + totalCapex + totalInventoryBuy;
  const m12 = rows[11];
  const m18 = rows[17];
  const m24 = rows[23];
  const productUnits = {
    aluminium: rows.reduce((s, r) => s + r.aluminiumUnits, 0),
    carbon: rows.reduce((s, r) => s + r.carbonUnits, 0),
    premium: rows.reduce((s, r) => s + r.premiumCarbonUnits, 0),
  };
  const health = troughRow.closingCash >= cashFloor ? "SAFE" : troughRow.closingCash >= 0 ? "WATCH" : "FUNDING GAP";
  const healthTone = health === "SAFE" ? "ok" : health === "WATCH" ? "warn" : "danger";

  const weeklyRunway = useMemo(
    () => build13WeekLiquidityProjection(accountingRows, cashFloor),
    [accountingRows, cashFloor],
  );

  const preCommitment = useMemo(
    () =>
      evaluatePreCommitmentGate({
        amountLakh: Number(commitmentAmountLakh),
        targetMonth: Number(commitmentMonth),
        baseRows: accountingRows,
        stressRows: stressAccountingRows,
        cashFloorLakh: cashFloor,
        liveCanonicalCashLakh: liveExposure.status === "ready" ? liveExposure.liveCanonicalCashLakh : null,
      }),
    [accountingRows, cashFloor, commitmentAmountLakh, commitmentMonth, liveExposure, stressAccountingRows],
  );

  async function loadLiveExposure() {
    setLiveExposure({ status: "loading" });
    try {
      const [cashRows, execution] = await Promise.all([
        listCanonicalCashAuthority(),
        getPurchaseExecutionData(),
      ]);
      const verified = (cashRows as Array<Record<string, unknown>>).filter((row) => Boolean(row.verified));
      const latestVerified = [...verified].reverse().find((row) => Boolean(row.source_reference ?? row.sourceReference));
      const liveCanonicalCashLakh = latestVerified
        ? Number(latestVerified.closing_cash_lakh ?? latestVerified.closingCashLakh ?? 0)
        : null;
      const liveCashMonth = latestVerified
        ? Number(latestVerified.plan_month ?? latestVerified.planMonth ?? 0)
        : 0;
      const openPos = (execution.purchaseOrders as Array<Record<string, unknown>>).filter((row) => {
        const status = String(row.status ?? "");
        return !["draft", "received", "cancelled"].includes(status);
      });
      const openCommittedPoInr = openPos.reduce((sum, row) => sum + Number(row.order_value_inr ?? 0), 0);
      setLiveExposure({
        status: "ready",
        liveCanonicalCashLakh,
        liveCashMonth,
        openCommittedPoLakh: openCommittedPoInr / 100_000,
        openPoCount: openPos.length,
      });
    } catch (error) {
      setLiveExposure({
        status: "error",
        error: error instanceof Error ? error.message : "Live cash & PO exposure unavailable.",
      });
    }
  }

  return (
    <div className="space-y-6">
      <header className="border-b border-border pb-4">
        <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-green">Finance · executive financial control · 36M</p>
        <h1 className="mt-1 font-display text-4xl text-accent">Consolidated Finance Overview</h1>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-muted">Review cash, funding, break-even, runway and the assumptions driving them. Open Transactions for ledger activity, Accounting & Statements for the books, or Planning & Control for the approved plan and variances.</p>
        <nav className="mt-4 flex flex-wrap gap-1.5" role="tablist" aria-label="Consolidated Finance views">
          {FINANCE_WORKSPACE_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors ${activeTab === tab.id ? "border-accent bg-accent text-accent-fg" : "border-border bg-surface/40 text-muted hover:border-accent/40 hover:text-fg"}`}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </header>

      <div className="rounded-xl border border-border bg-surface/40 p-3">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-green">Forecast scenario</span>
            {scenarios.map((item) => (
              <button key={item.id} type="button" onClick={() => setScenario(item.id)} className={`rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors ${scenario === item.id ? "border-accent bg-accent text-accent-fg" : "border-border text-muted hover:border-accent/40 hover:text-fg"}`}>
                {item.label}
              </button>
            ))}
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted">
            <input type="checkbox" checked={drawStandby} onChange={(e) => setDrawStandby(e.target.checked)} className="accent-current" />
            Include standby funding in this view
          </label>
        </div>
      </div>

      {activeTab === "overview" ? (
        <>
          <div className="rounded-xl border border-border bg-surface/35 p-5 sm:p-6">
            <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-green">Executive status</p>
                <div className="mt-1 flex items-baseline gap-3">
                  <h2 className="font-display text-3xl text-accent">{health}</h2>
                  <span className="text-sm text-muted">{scenario} forecast · approved R{approvedPlan.revision}</span>
                </div>
                <p className="mt-2 max-w-2xl text-xs leading-5 text-muted">Status and runway use timed accounting cash after receivables, payables, tax and GST settlement. The operating chart uses approved Integrated Operating Plan R{approvedPlan.revision}; scenario controls on this page are view-only forecast comparisons.</p>
              </div>
              <div className={`rounded-lg border px-4 py-3 text-right ${healthTone === "ok" ? "border-ok/40" : healthTone === "warn" ? "border-warn/40" : "border-danger/40"}`}>
                <p className="text-[10px] uppercase tracking-[0.14em] text-green">Accounting cash trough</p>
                <p className={`mt-1 text-2xl font-semibold tabular-nums ${healthTone === "ok" ? "text-ok" : healthTone === "warn" ? "text-warn" : "text-danger"}`}>{money(troughRow.closingCash)}</p>
                <p className="text-xs text-muted">
                  Month {troughRow.m} · floor {money(cashFloor)}
                </p>
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi label="Cash trough" value={money(troughRow.closingCash)} hint={`M${troughRow.m} · floor ${money(cashFloor)}`} tone={healthTone} />
            <Kpi label="Planned funding" value={money(at.financingCashFlow)} hint="Scheduled financing inflows" />
            <Kpi label="Break-even" value={breakEven ? `M${breakEven}` : "Not reached"} hint="EBITDA ≥ 0" tone={breakEven ? "ok" : "warn"} />
            <Kpi label="Runway" value={`${runway.toFixed(1)} mo`} hint={runwayIndex < 0 ? "No modeled cash breach" : `Cash breach M${accountingRows[runwayIndex].m}`} tone={runway >= 12 ? "ok" : runway >= 6 ? "warn" : "danger"} />
          </div>

          <Panel title="The money chain" kicker="Cause → effect">
            <div className="grid gap-2 md:grid-cols-7">
              {[
                ["01", "Units", `${t.units}`],
                ["02", "Revenue", money(at.revenue)],
                ["03", "COGS", money(totalCogs)],
                ["04", "Gross profit", money(grossProfit)],
                ["05", "Outflow", money(operatingOutflow)],
                ["06", "Funding", money(at.financingCashFlow)],
                ["07", "Cash trough", money(troughRow.closingCash)],
              ].map(([n, label, value], i) => (
                <div key={label} className="relative rounded-lg border border-border bg-surface p-3">
                  {i < 6 ? <span className="absolute -right-2 top-1/2 z-10 hidden -translate-y-1/2 text-subtle lg:block">→</span> : null}
                  <span className="text-[10px] text-accent">{n}</span>
                  <p className="mt-2 text-[10px] uppercase tracking-[0.12em] text-green">{label}</p>
                  <p className="mt-1 text-base font-semibold tabular-nums text-fg">{value}</p>
                </div>
              ))}
            </div>
            <p className="mt-4 text-xs leading-5 text-muted">ASP × mix × units creates revenue. Revenue less COGS creates gross profit. Opex, capex and inventory purchases consume cash. Funding changes liquidity; it does not improve operating margin.</p>
          </Panel>

          <FinanceVisual rows={rows} title="36-month financial trajectory" />

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="Management checkpoints" kicker="What should be true by each phase">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[620px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-border text-subtle">
                      <th className="pb-2 font-normal">Checkpoint</th>
                      <th className="pb-2 font-normal">Units</th>
                      <th className="pb-2 font-normal">Revenue</th>
                      <th className="pb-2 font-normal">Closing cash</th>
                      <th className="pb-2 font-normal">Inventory</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[
                      ["M12", m12],
                      ["M18", m18],
                      ["M24", m24],
                      ["M36", last],
                    ].map(([label, r]) => (
                      <tr key={label as string} className="border-b border-border last:border-0">
                        <td className="py-3 font-medium text-fg">{String(label)}</td>
                        <td className="py-3 tabular-nums">{(r as typeof last).units}</td>
                        <td className="py-3 tabular-nums">{money((r as typeof last).revenue)}</td>
                        <td className={`py-3 tabular-nums ${(accountingRows[(r as typeof last).m - 1]?.closingCash ?? 0) < cashFloor ? "text-warn" : "text-fg"}`}>{money(accountingRows[(r as typeof last).m - 1]?.closingCash ?? 0)}</td>
                        <td className="py-3 tabular-nums">{money((r as typeof last).inventory)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
            <Panel title="Portfolio volumetrics" kicker="Units behind the financial result">
              <div className="space-y-3">
                {[
                  ["Aluminium", productUnits.aluminium],
                  ["Carbon", productUnits.carbon],
                  ["Premium Carbon", productUnits.premium],
                ].map(([label, units]) => {
                  const n = Number(units);
                  const share = t.units ? (n / t.units) * 100 : 0;
                  return (
                    <div key={label as string}>
                      <div className="flex justify-between text-xs">
                        <span className="text-muted">{label}</span>
                        <span className="tabular-nums text-fg">
                          {n} · {share.toFixed(0)}%
                        </span>
                      </div>
                      <div className="mt-1 h-2 overflow-hidden rounded-full bg-bg">
                        <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, share)}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3">
                <div className="rounded-lg border border-border p-3">
                  <p className="text-[10px] uppercase tracking-wider text-green">Accounting purchases</p>
                  <p className="mt-1 text-lg tabular-nums text-fg">{money(totalInventoryBuy)}</p>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <p className="text-[10px] uppercase tracking-wider text-green">Capex</p>
                  <p className="mt-1 text-lg tabular-nums text-fg">{money(totalCapex)}</p>
                </div>
              </div>
            </Panel>
          </div>

          <Panel title="Funding decision" kicker="Liquidity guardrail">
            <div className="grid gap-4 md:grid-cols-[1fr_auto] md:items-end">
              <div>
                <p className="text-sm text-muted">To preserve a <span className="text-fg">₹{cashFloor}L</span> management floor at the accounting cash trough:</p>
                <p className="mt-2 font-display text-2xl text-fg">{fundingBuffer > 0 ? `${money(fundingBuffer)} buffer` : "No extra buffer"}</p>
                <p className="mt-1 text-xs text-muted">Current planned funding: {money(at.financingCashFlow)}. Stress trough: {money(stressTrough.closingCash)}.</p>
              </div>
              <Link to="/command/cash" className="text-sm font-semibold text-accent hover:text-fg">Open Cash & Bank →</Link>
            </div>
          </Panel>

          <details className="rounded-xl border border-border bg-surface/25 p-4">
            <summary className="cursor-pointer text-sm font-semibold text-fg">Related analysis & operating drivers</summary>
            <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              <Link className="rounded-lg border border-border px-3 py-2 text-xs font-semibold text-muted hover:border-accent hover:text-accent" to="/command/planning">Integrated Operating Plan</Link>
              <Link className="rounded-lg border border-border px-3 py-2 text-xs font-semibold text-muted hover:border-accent hover:text-accent" to="/command/finance-control">Budget vs Forecast vs Actual</Link>
              <Link className="rounded-lg border border-border px-3 py-2 text-xs font-semibold text-muted hover:border-accent hover:text-accent" to="/command/scenarios">Scenarios</Link>
              <Link className="rounded-lg border border-border px-3 py-2 text-xs font-semibold text-muted hover:border-accent hover:text-accent" to="/command/production">Production</Link>
              <Link className="rounded-lg border border-border px-3 py-2 text-xs font-semibold text-muted hover:border-accent hover:text-accent" to="/command/sales">Demand & Orders</Link>
              <Link className="rounded-lg border border-border px-3 py-2 text-xs font-semibold text-muted hover:border-accent hover:text-accent" to="/command/aluminium-finance">Aluminium Vertical</Link>
            </div>
          </details>
        </>
      ) : null}

      {activeTab === "liquidity" ? (
        <div className="space-y-4">
          <Panel title="Aladdin pre-commitment cash guardrail" kicker="Advisory only · evaluates cash-floor & stress impact before committing PO or hiring spend">
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="text-xs text-muted">
                  <span className="block text-[10px] font-semibold uppercase tracking-wide">Proposed commitment (₹ lakh)</span>
                  <input
                    type="number"
                    min="0.01"
                    step="0.1"
                    value={commitmentAmountLakh}
                    onChange={(event) => setCommitmentAmountLakh(event.target.value)}
                    className="control mt-1 w-full"
                  />
                </label>
                <label className="text-xs text-muted">
                  <span className="block text-[10px] font-semibold uppercase tracking-wide">Target plan month</span>
                  <input
                    type="number"
                    min="1"
                    max={accountingRows.length || 36}
                    step="1"
                    value={commitmentMonth}
                    onChange={(event) => setCommitmentMonth(event.target.value)}
                    className="control mt-1 w-full"
                  />
                </label>
                <div className="flex items-end">
                  <button
                    type="button"
                    onClick={() => void loadLiveExposure()}
                    disabled={liveExposure.status === "loading"}
                    className="w-full rounded-md border border-accent/40 bg-accent/10 px-3 py-2 text-xs font-semibold text-accent hover:bg-accent/15 disabled:opacity-50"
                  >
                    {liveExposure.status === "loading" ? "Loading live exposure…" : "Load live cash & open PO exposure"}
                  </button>
                </div>
              </div>

              {liveExposure.status === "error" ? (
                <p className="text-xs text-danger">{liveExposure.error}</p>
              ) : null}
              {liveExposure.status === "ready" ? (
                <div className="grid gap-2 sm:grid-cols-3">
                  <div className="rounded-lg border border-border bg-bg/60 p-2.5 text-xs">
                    <p className="text-[10px] uppercase tracking-wide text-subtle">Live verified cash</p>
                    <p className="mt-1 font-semibold tabular-nums text-fg">
                      {liveExposure.liveCanonicalCashLakh === null ? "No verified balance" : `${money(liveExposure.liveCanonicalCashLakh, 2)} (M${liveExposure.liveCashMonth})`}
                    </p>
                  </div>
                  <div className="rounded-lg border border-border bg-bg/60 p-2.5 text-xs">
                    <p className="text-[10px] uppercase tracking-wide text-subtle">Open committed POs</p>
                    <p className="mt-1 font-semibold tabular-nums text-fg">{money(liveExposure.openCommittedPoLakh, 2)} ({liveExposure.openPoCount})</p>
                  </div>
                  <div className="rounded-lg border border-border bg-bg/60 p-2.5 text-xs">
                    <p className="text-[10px] uppercase tracking-wide text-subtle">Live cash coverage</p>
                    <p className="mt-1 font-semibold tabular-nums text-fg">
                      {preCommitment.liveCashCoveragePct === null ? "—" : `${preCommitment.liveCashCoveragePct.toFixed(0)}%`}
                    </p>
                  </div>
                </div>
              ) : null}

              <div className={`rounded-xl border p-4 ${preCommitment.verdict === "PASS" ? "border-ok/40 bg-ok/5" : preCommitment.verdict === "WARN" ? "border-warn/40 bg-warn/5" : preCommitment.verdict === "BLOCK" ? "border-danger/40 bg-danger/5" : "border-border bg-surface/40"}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className={`text-sm font-bold uppercase tracking-wide ${preCommitment.verdict === "PASS" ? "text-ok" : preCommitment.verdict === "WARN" ? "text-warn" : preCommitment.verdict === "BLOCK" ? "text-danger" : "text-muted"}`}>
                    Pre-commitment verdict: {preCommitment.verdict}
                  </p>
                  <span className="text-[10px] uppercase tracking-wide text-subtle">Advisory only · does not block DB writers</span>
                </div>
                <p className="mt-1 text-xs leading-5 text-muted">{preCommitment.reason}</p>
                <div className="mt-3 grid gap-2 sm:grid-cols-4 text-xs">
                  <div><span className="text-[10px] text-subtle">Base before</span><p className="font-semibold tabular-nums">{money(preCommitment.baseTroughBeforeLakh, 2)}</p></div>
                  <div><span className="text-[10px] text-subtle">Base after</span><p className="font-semibold tabular-nums">{money(preCommitment.baseTroughAfterLakh, 2)}</p></div>
                  <div><span className="text-[10px] text-subtle">Stress before</span><p className="font-semibold tabular-nums">{money(preCommitment.stressTroughBeforeLakh, 2)}</p></div>
                  <div><span className="text-[10px] text-subtle">Stress after</span><p className="font-semibold tabular-nums">{money(preCommitment.stressTroughAfterLakh, 2)}</p></div>
                </div>
              </div>
            </div>
          </Panel>

          <Panel
            title="13-Week Rolling Cash Runway"
            kicker={`Modeled from approved Integrated Operating Plan R${approvedPlan.revision} — not posted accounting actuals`}
          >
            <div className="mb-3 flex flex-wrap gap-3 text-xs text-muted">
              <span>Min projected cash: <strong className="tabular-nums text-fg">{money(weeklyRunway.minProjectedCashLakh, 2)}</strong></span>
              <span>Floor: <strong className="tabular-nums text-fg">{money(cashFloor, 2)}</strong></span>
              <span>Breach weeks (&lt; 0): <strong className={`tabular-nums ${weeklyRunway.breachWeeksCount > 0 ? "text-danger" : "text-ok"}`}>{weeklyRunway.breachWeeksCount}</strong></span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-[10px] uppercase tracking-wide text-subtle">
                    <th className="pb-2 font-normal">Week</th>
                    <th className="pb-2 font-normal">Plan month</th>
                    <th className="pb-2 font-normal text-right">Inflows</th>
                    <th className="pb-2 font-normal text-right">Outflows</th>
                    <th className="pb-2 font-normal text-right">Funding</th>
                    <th className="pb-2 font-normal text-right">Projected cash</th>
                    <th className="pb-2 font-normal text-right">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {weeklyRunway.weeks.map((week) => (
                    <tr key={week.label} className="border-b border-border/70 last:border-0">
                      <td className="py-2 font-mono font-semibold text-fg">{week.label}</td>
                      <td className="py-2 text-muted">M{week.planMonth}</td>
                      <td className="py-2 text-right tabular-nums text-fg">{money(week.inflowsLakh, 2)}</td>
                      <td className="py-2 text-right tabular-nums text-muted">{money(week.outflowsLakh, 2)}</td>
                      <td className="py-2 text-right tabular-nums text-muted">{money(week.fundingLakh, 2)}</td>
                      <td className={`py-2 text-right font-semibold tabular-nums ${week.status === "BREACH" ? "text-danger" : week.status === "WATCH" ? "text-warn" : "text-fg"}`}>
                        {money(week.projectedCashLakh, 2)}
                      </td>
                      <td className="py-2 text-right">
                        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${week.status === "BREACH" ? "border-danger/40 text-danger" : week.status === "WATCH" ? "border-warn/40 text-warn" : "border-ok/40 text-ok"}`}>
                          {week.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
      ) : null}

      {activeTab === "books" ? (
        <Panel title="Transactions & Books" kicker="Canonical finance and accounting destinations">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { to: "/command/cash", title: "Cash & Bank", desc: "Canonical cash authority and funding receipt register." },
              { to: "/command/payables", title: "Payables", desc: "Three-way-matched supplier invoices and payments." },
              { to: "/command/receivables", title: "Receivables", desc: "Shipment-derived customer invoices and collections." },
              { to: "/command/sales-ledger", title: "Sales Ledger", desc: "Commercial revenue register and invoicing timeline." },
              { to: "/command/accounting", title: "Accounting Workbench", desc: "Double-entry ledger, postings and period controls." },
              { to: "/command/accounting/people-office-payments", title: "Expense & Reimbursement Register", desc: "People, office and operational expense records." },
              { to: "/command/accounting-statements", title: "Financial Statements", desc: "Trial balance, P&L, Balance Sheet and Tally parity." },
              { to: "/command/aluminium-finance", title: "Aluminium Vertical", desc: "Separate aluminium business financial view." },
            ].map((item) => (
              <Link
                key={item.to}
                to={item.to as never}
                className="rounded-xl border border-border bg-surface/40 p-3.5 transition-colors hover:border-accent"
              >
                <p className="text-sm font-semibold text-fg">{item.title}</p>
                <p className="mt-1 text-xs leading-5 text-muted">{item.desc}</p>
              </Link>
            ))}
          </div>
        </Panel>
      ) : null}

      {activeTab === "audit" ? (
        <Panel title="Audit & Governance" kicker="Verification, variance and statutory controls">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { to: "/command/ca-audit", title: "CA Audit", desc: "Independent verification of the canonical finance model." },
              { to: "/command/ca-certificate-register", title: "CA Certificate Register", desc: "Signed CA certificate artifacts and SQL integrity." },
              { to: "/command/finance-control", title: "Budget vs Forecast vs Actual", desc: "Variance review against approved R" + approvedPlan.revision + " plan." },
              { to: "/command/funding", title: "Funding Lifecycle", desc: "Equity, loan drawdowns, grants and condition tracking." },
              { to: "/command/governance", title: "Governance Approvals", desc: "Approval gates, decision evidence and ownership." },
              { to: "/command/risk", title: "Risk Register", desc: "Operational, supply and financial risk tracking." },
              { to: "/command/legal", title: "Legal & IP", desc: "Statutory filings, agreements and IP control." },
              { to: "/command/people-office", title: "People & Office", desc: "Team master, roles and office administration." },
            ].map((item) => (
              <Link
                key={item.to}
                to={item.to as never}
                className="rounded-xl border border-border bg-surface/40 p-3.5 transition-colors hover:border-accent"
              >
                <p className="text-sm font-semibold text-fg">{item.title}</p>
                <p className="mt-1 text-xs leading-5 text-muted">{item.desc}</p>
              </Link>
            ))}
          </div>
        </Panel>
      ) : null}

      <div className="rounded-xl border border-border bg-surface/35 p-4 text-xs leading-5 text-muted">
        <span className="font-semibold text-green">Decision rule:</span> use the Integrated Operating Plan for governed company planning, Engineering / Commercial / Operations for source reality, Finance for financial consequences, and Budget vs Forecast vs Actual for variance review. Accounting cash drives liquidity signals; actual accounting, tax, GST and statutory reporting still require CA reconciliation.
      </div>
    </div>
  );
}
