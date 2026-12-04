import type {Sql} from './db';
import type {FinanceAssumptions,ScenarioId,MonthRow} from './finance/model';
import type {AccountingAssumptions,AccountingRow} from './finance/accounting';
type PlanRecord={id:string;revision:number|string;horizon_months:number|string;scenario:ScenarioId;draw_standby:boolean;approved_at:string;finance_json:FinanceAssumptions;accounting_json:AccountingAssumptions};
type Close={id:string;period_start:string;period_end:string;revision:number|string;actual_units:number|string;actual_revision:number|string|null};
type Model=(scenario:ScenarioId,drawStandby:boolean,finance:FinanceAssumptions)=>MonthRow[];
type Account=(rows:MonthRow[],accounting:AccountingAssumptions)=>AccountingRow[];
const unavailable=()=>({schemaVersion:'VYNDI_APPROVED_OPERATING_PROJECTION_V1' as const,status:'UNAVAILABLE' as const,readOnly:true,reason:'Current approved 36-month plan or canonical model inputs unavailable.'});
const finite=(x:unknown)=>typeof x==='number'&&Number.isFinite(x)?x:null;
const money=(x:unknown)=>{const n=finite(x);return n===null||Math.abs(n)>1e7?null:Math.round(n*100000*100)/100;};
const monthAt=(start:string,i:number)=>{const [y,m]=start.split('-').map(Number);return new Date(Date.UTC(y,m-1+i,1)).toISOString().slice(0,7);};
export async function readApprovedOperatingProjection(sql:Sql,buildModel:Model,buildAccounting:Account){
 try{
  const [p]=await sql.query<PlanRecord>(`select id,revision,horizon_months,scenario,draw_standby,approved_at::text,finance_json,accounting_json from vyndi_plan_revisions where status='approved' and btrim(approved_by)<>'' and approved_at is not null order by revision desc limit 1`);
  const plan=p?.finance_json?.operatingPlan;
  if(!p||Number(p.horizon_months)!==36||!Number.isSafeInteger(Number(p.revision))||Number(p.revision)<1||!['base','delayed','stress'].includes(p.scenario)||!plan||plan.horizonMonths!==36||!/^\d{4}-(0[1-9]|1[0-2])$/.test(plan.horizonStart)||!p.accounting_json||typeof p.draw_standby!=='boolean'||!Number.isFinite(Date.parse(p.approved_at)))return unavailable();
  const scenarios=(['base','delayed','stress'] as const).map(scenario=>{
   const planning=buildModel(scenario,p.draw_standby,p.finance_json),accounting=buildAccounting(planning,p.accounting_json);
   if(planning.length!==36||accounting.length!==36||planning.some((r,i)=>r.m!==i+1||accounting[i].m!==i+1))throw Error('PLAN_MONTHS');
   return {scenario,months:planning.map((r,i)=>{
    const a=accounting[i];
    return {month:monthAt(plan.horizonStart,i),planMonth:i+1,units:finite(r.units),revenueInr:money(r.revenue),cogsInr:money(r.cogs),grossProfitInr:money(a.grossProfit),opexInr:money(a.opex),ebitdaInr:money(a.ebitda),netProfitInr:money(a.netProfit),capexInr:money(r.capex),fundingInr:money(r.funding),closingCashInr:money(a.closingCash),operatingCashFlowInr:money(a.operatingCashFlow),investingCashFlowInr:money(a.investingCashFlow),financingCashFlowInr:money(a.financingCashFlow),receivablesInr:money(a.receivables),payablesInr:money(a.payables),inventoryInr:money(a.inventory),balanceCheckInr:money(a.balanceCheck)};
   })};
  });
  // Only the current horizon's complete, explicitly attributed, latest closes.
  // No inference of a close from orders, job cards, or simulation.
  let closedDemand:{month:string;units:number;closeId:string;revision:number}[]=[];
  let closedDemandStatus:'OBSERVED'|'UNAVAILABLE'='UNAVAILABLE';
  try{
   const closes=await sql.query<Close>(`select distinct on(period_start) id,period_start::text,period_end::text,revision,actual_units,actual_revision from vyndi_learning_period_closes
    where period_start >= $1::date and period_start < $2::date and period_end = (date_trunc('month',period_start)+interval '1 month - 1 day')::date
    and period_start=date_trunc('month',period_start)::date and closed_at>=period_end::timestamptz and closed_at<=now()
    and actual_revision is not null and btrim(source_reference)<>'' and btrim(closed_by)<>''
    and id !~* '^(TEST|UAT|FIXTURE|VAOS-QUAL|VAOS-CANARY)[-_:]'
    and source_reference !~* '^(test:|fixture:|synthetic:|training:|qualification:|canary:|simulation:)'
    order by period_start,revision desc`,[plan.horizonStart+'-01',monthAt(plan.horizonStart,36)+'-01']);
   closedDemand=closes.flatMap(c=>{const n=Number(c.actual_units),rev=Number(c.revision);return Number.isFinite(n)&&n>=0&&Number.isSafeInteger(rev)&&rev>0?[{month:String(c.period_start).slice(0,7),units:n,closeId:c.id,revision:rev}]:[];});
   closedDemandStatus=closedDemand.length===closes.length?'OBSERVED':'UNAVAILABLE';
   if(closedDemandStatus==='UNAVAILABLE')closedDemand=[];
  }catch{/* Missing close evidence is independent of approved plan. */}
  // Management records are source-relative months, not automatically aligned
  // calendar closes. Preserve verification state and nulls, omit source text
  // which may contain bank identifiers or personal data.
  let managementActuals:Record<string,unknown>[]=[];
  let managementActualsStatus:'OBSERVED'|'UNAVAILABLE'='UNAVAILABLE';
  try{
   const recorded=await sql.query<Record<string,unknown>>(`select plan_month,revision,verified,updated_at::text,
    revenue,units,cogs,opex,closing_cash,inventory,receivables,payables
    from vyndi_monthly_actuals where plan_month between 1 and 36 order by plan_month`);
   const asNumber=(v:unknown)=>v===null||v===undefined||v===''?null:finite(Number(v));
   const asMoney=(v:unknown)=>money(asNumber(v));
   managementActuals=recorded.map(r=>{
    const verified=r.verified===true;
    return {planMonth:Number(r.plan_month),revision:Number(r.revision),verified,updatedAt:r.updated_at,
     units:verified?asNumber(r.units):null,revenueInr:verified?asMoney(r.revenue):null,
     cogsInr:verified?asMoney(r.cogs):null,opexInr:verified?asMoney(r.opex):null,
     closingCashInr:verified?asMoney(r.closing_cash):null,inventoryInr:verified?asMoney(r.inventory):null,
     receivablesInr:verified?asMoney(r.receivables):null,payablesInr:verified?asMoney(r.payables):null};
   });
   managementActualsStatus='OBSERVED';
  }catch{/* No management value inferred. */}
  const baselineMilestones=Object.entries(plan.milestoneMonths??{}).filter(([k,v])=>['foundation','engineeringBaseline','prototypeValidation','toolingPilot','commercialLaunch'].includes(k)&&Number.isInteger(v)&&v>=1&&v<=36).map(([id,month])=>({id,planMonth:month,month:monthAt(plan.horizonStart,month-1)}));
  return {schemaVersion:'VYNDI_APPROVED_OPERATING_PROJECTION_V1' as const,status:'MODELED_APPROVED_PLAN' as const,readOnly:true,planId:p.id,revision:Number(p.revision),approvedAt:p.approved_at,approvedScenario:p.scenario,horizonStart:plan.horizonStart,horizonMonths:36,cashFloorInr:money(plan.cashFloorLakh),scenarios,baselineMilestones,closedDemand,closedDemandStatus,managementActuals,managementActualsStatus,forecastStatus:'SCENARIO_PROJECTION_NOT_EMPIRICAL_FORECAST',observedAt:new Date().toISOString()};
 }catch{return unavailable();}
}
