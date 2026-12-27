import test from "node:test";
import assert from "node:assert/strict";
import {validateBiScope,classifyBiSample,readEnterpriseBi,readExecutiveBiSignals,VYNDI_BI_DEPARTMENTS} from "./vaos-enterprise-bi-read.ts";
test("all 16 departmental ledgers are explicitly mapped",()=>{
 assert.equal(Object.keys(VYNDI_BI_DEPARTMENTS).length,16);
 assert.equal(new Set(Object.values(VYNDI_BI_DEPARTMENTS).map(x=>x.table)).size,16);
});
test("scope is bounded and never interpolates untrusted source identifiers",()=>{
 assert.equal(validateBiScope({employeeId:"finance",from:"2026-10-01",to:"2026-10-15"}).employeeId,"finance");
 for(const x of [{employeeId:"finance; drop table x",from:"2026-10-01",to:"2026-10-15"},
 {employeeId:"all",from:"2024-01-01",to:"2026-10-15"},
 {employeeId:"all",from:"2026-10-10",to:"2026-10-15",limit:101},
 {employeeId:"all",from:"2026-10-10",to:"2026-10-15",offset:-1},
 {employeeId:"all",from:"2099-10-20",to:"2099-10-21"}])
 assert.throws(()=>validateBiScope(x),/INVALID_BI_SCOPE/);
});
test("source field projection never leaks free-text PII or secrets",()=>{
 const item=classifyBiSample({id:"REV-1",status:"OPEN",updated_at:"2026-10-12T12:00:00Z",
  email:"private@example.com",salary:999,notes:"secret",token:"x"});
 assert.equal(item.date,"2026-10-12");
 assert.equal(item.status,"OPEN");
 assert.deepEqual(Object.keys(item.fields).sort(),["id","status","updated_at"]);
});

test("release decisions, people lifecycles and business values retain source semantics",()=>{
 assert.equal(classifyBiSample({decision:"blocked",decided_at:"2026-10-10T00:00:00Z"}).status,"blocked");
 assert.equal(classifyBiSample({lifecycle_status:"approved",operational_status:"active"}).status,"active");
 const row=classifyBiSample({id:"SO",units:0,asp_lakh:2.5,notes:"private"});
 assert.equal(row.fields.units,0);
 assert.equal(row.fields.asp_lakh,2.5);
 assert.equal(row.fields.notes,undefined);
});

test("impossible dates and inherited object names are rejected",()=>{
 for(const input of [{employeeId:"toString",from:"2026-10-01",to:"2026-10-15"},
  {employeeId:"all",from:"2026-02-30",to:"2026-03-01"}])assert.throws(()=>validateBiScope(input));
});
test("BI counts use entire scoped source, not the page size; one query per ledger",async()=>{
 const calls:{query:string;params:unknown[]}[]=[];
 const fake={query:async(query:string,params:unknown[])=>{
  if(query.includes("with latest_close"))return [];
  calls.push({query,params});
  return [{summary:[{status:"OPEN",quantity:113,current:113,undated:0,training:2,unknown:113},
   {status:"COMPLETED",quantity:44,current:44,undated:0,training:0,unknown:44}],
   records:[{id:"A",status:"OPEN",updated_at:"2026-10-12T00:00:00Z"}]}];
 }};
 const result=await readEnterpriseBi(fake as never,{employeeId:"production",from:"2026-10-01",to:"2026-10-15",limit:1});
 const first=result.departments[0];
 assert.equal(first.status,"OBSERVED");
 if(first.status!=="OBSERVED")throw Error();
 assert.equal(first.periodEventCount,157);
 assert.equal(first.records.length,1);
 assert.equal(first.detailPage.hasMore,true);
 assert.equal(calls.length,2);
 assert.deepEqual(calls[0].params.slice(0,4),["2026-10-01","2026-10-15",1,0]);
 assert.equal(first.currentSourceCount,157);
 assert.equal(first.currentAttentionCount,113);
 assert.equal(first.excludedTrainingCount,2);
 assert.equal(first.sources.length,2);
 assert.ok(calls.every(x=>x.query.includes('not training')));
});

test("undated pending cases remain visible in current backlog when no period event occurred",async()=>{
 const source={query:async()=>[{summary:[{status:"OPEN",quantity:0,current:10,undated:10,training:0,unknown:10}],records:[]}]};
 const r=await readEnterpriseBi(source as never,{employeeId:"risk",from:"2026-10-01",to:"2026-10-15"});
 const x=r.departments[0];
 assert.equal(x.status,"OBSERVED");
 if(x.status!=="OBSERVED")throw Error();
 assert.equal(x.periodEventCount,0);
 assert.equal(x.currentSourceCount,10);
 assert.equal(x.currentAttentionCount,10);
 assert.equal(x.undatedCount,10);
});

test("missing authoritative schema is unavailable, never zero",async()=>{
 const fake={query:async()=>{throw new Error("missing source")}};
 const result=await readEnterpriseBi(fake as never,{employeeId:"security",from:"2026-10-01",to:"2026-10-15"});
 assert.equal(result.departments[0].status,"UNAVAILABLE");
 assert.equal("periodEventCount" in result.departments[0],false);
});


test("specialist source scope cannot escape its employee's governed sources",()=>{
 assert.equal(validateBiScope({employeeId:'qa',sourceTable:'vyndi_quality_capas',from:'2026-10-01',to:'2026-10-15'}).sourceTable,'vyndi_quality_capas');
 for(const employeeId of ['all','commercial'])assert.throws(()=>validateBiScope({employeeId,sourceTable:'vyndi_quality_capas',from:'2026-10-01',to:'2026-10-15'}),/BI_SOURCE/);
});

test("executive BI exposes full CRM, HR and dispatch aggregates without personal rows",async()=>{
 const queries:string[]=[];
 const query=async(statement:string)=>{
  queries.push(statement);
  const dataset=statement.includes('vyndi_crm_customers')?'crmCustomers':
   statement.includes('vyndi_crm_activities')?'crmFollowups':
   statement.includes('vyndi_people_records')?'hrWorkforce':
   statement.includes('vyndi_people_attendance_current')?'hrAttendance':
   statement.includes('vyndi_people_payroll_readiness_current')?'hrPayrollReadiness':
   statement.includes('vyndi_dispatch_register')?'dispatch':
   statement.includes('vyndi_crm_order_links')?'crmOrderLinks':null;
  if(!dataset)throw Error('unexpected query');
  return [{category:dataset,status:'observed',record_count:3}];
 };
 const report=await readExecutiveBiSignals({query} as never);
 assert.equal(report.schemaVersion,'VYNDI_EXECUTIVE_SIGNALS_V1');
 assert.equal(report.readOnly,true);
 assert.equal(report.groupFinanceQualified,false);
 assert.equal(report.forecastQualified,false);
 assert.deepEqual(Object.keys(report.datasets),['crmCustomers','crmFollowups','hrWorkforce','hrAttendance','hrPayrollReadiness','crmOrderLinks','dispatch']);
 assert.equal(queries.length,7);
 for(const value of Object.values(report.datasets)){
  assert.equal(value.status,'OBSERVED');
  assert.equal(value.total,3);
  assert.deepEqual(Object.keys(value.rows[0]).sort(),['category','record_count','status']);
 }
 assert.match(queries[6],/group\s+by\s+shipment_id/i);
});
test("malformed personal data or missing source fails only its own dataset closed",async()=>{
 const read=await readExecutiveBiSignals({query:async(statement:string)=>{
  if(statement.includes('vyndi_crm_customers'))return [{category:'dealer',status:'active',record_count:2,email:'leak@example.com'}];
  if(statement.includes('vyndi_dispatch_register'))throw Error('view unavailable');
  return [{category:'employee',status:'approved',record_count:0}];
 }} as never);
 assert.equal(read.datasets.crmCustomers.status,'HOLD');
 assert.equal(read.datasets.crmCustomers.total,null);
 assert.deepEqual(read.datasets.crmCustomers.rows,[]);
 assert.equal(read.datasets.dispatch.status,'HOLD');
 assert.equal(read.datasets.hrWorkforce.status,'OBSERVED');
 assert.equal(read.datasets.hrWorkforce.total,0);
 assert.ok(!JSON.stringify(read).includes('leak@example.com'));
});

test("executiveOnly signed aggregate mode does not scan 53 detailed ledgers",async()=>{
 const requests:string[]=[];
 const sql={query:async(statement:string)=>{
  requests.push(statement);
  if(!/\b(count|group by)\b/i.test(statement))throw Error('Full departmental ledger queried');
  return [{category:'test',status:'observed',record_count:1}];
 }};
 const data=await readEnterpriseBi(sql as never,{employeeId:'all',from:'2026-11-01',to:'2026-11-05',executiveOnly:true});
 assert.equal(data.schemaVersion,'VYNDI_ENTERPRISE_BI_V1');
 assert.equal(data.scope,'all');
 assert.equal(data.executiveSignals?.schemaVersion,'VYNDI_EXECUTIVE_SIGNALS_V1');
 assert.equal(data.departments.length,0);
 assert.equal(requests.length,7);
 await assert.rejects(async()=>readEnterpriseBi(sql as never,{employeeId:'finance',from:'2026-11-01',to:'2026-11-05',executiveOnly:true}),/INVALID_BI_SCOPE/);
});

test("executive BI source includes privacy-safe canonical CRM order linkage without personal data",async()=>{
 const statements:string[]=[];
 const report=await readExecutiveBiSignals({query:async(statement:string)=>{
  statements.push(statement);
  return [{category:'dealer',status:'confirmed',record_count:2}];
 }} as never);
 assert.equal(report.datasets.crmOrderLinks.status,'OBSERVED');
 assert.equal(report.datasets.crmOrderLinks.total,2);
 assert.equal(statements.length,7);
 const sql=statements.find(s=>s.includes('vyndi_crm_order_links'));
 assert.ok(sql);
 assert.match(sql!,/vyndi_sales_orders/);
 assert.match(sql!,/count\s*\(\s*distinct/i);
 assert.doesNotMatch(sql!,/select\s+\*|customer_id\s+as|email|phone|primary_contact/i);
});
test("dispatch BI groups once per shipment and treats void-only invoices as not issued",async()=>{
 let dispatchSql='';
 await readExecutiveBiSignals({query:async(statement:string)=>{
  if(statement.includes('vyndi_dispatch_register'))dispatchSql=statement;
  return [{category:'dispatch',status:'posted / invoice issued',record_count:1}];
 }} as never);
 assert.match(dispatchSql,/group\s+by\s+shipment_id/i);
 assert.match(dispatchSql,/invoice_status\s*=\s*'issued'/i);
 assert.doesNotMatch(dispatchSql,/group\s+by\s+status\s*,\s*invoice_status/i);
});

test("approved operating projection preserves exact plan revision, modeled values, and missing closed actuals",async()=>{
 const {readApprovedOperatingProjection}=await import("./vaos-approved-operating-projection.ts");
 const record={id:"PLAN-1",revision:10,horizon_months:36,scenario:"stress",draw_standby:true,approved_at:"2026-11-22T15:14:51Z",finance_json:{operatingPlan:{horizonStart:"2026-09",horizonMonths:36,cashFloorLakh:3}},accounting_json:{}};
 const model=(_scenario:unknown,_standby:unknown,_finance:unknown)=>Array.from({length:36},(_,i)=>({m:i+1,units:i,revenue:i,cogs:i/2,capex:1,funding:2}));
 const account=(rows:ReturnType<typeof model>,_accounting:unknown)=>rows.map(r=>({m:r.m,grossProfit:r.revenue-r.cogs,opex:1,ebitda:0,netProfit:0,closingCash:3,operatingCashFlow:0,investingCashFlow:0,financingCashFlow:0,receivables:0,payables:0,inventory:0,balanceCheck:0}));
 const sql={query:async(statement:string)=>statement.includes("vyndi_plan_revisions")?[record]:[]};
 const p=await readApprovedOperatingProjection(sql as never,model as never,account as never);
 assert.equal(p.status,"MODELED_APPROVED_PLAN");
 if(p.status!=="MODELED_APPROVED_PLAN")throw Error();
 assert.equal(p.revision,10);assert.equal(p.approvedScenario,"stress");assert.equal(p.scenarios.length,3);
 assert.equal(p.scenarios[0].months.length,36);assert.equal(p.scenarios[0].months[1].revenueInr,100000);
 assert.equal(p.closedDemand.length,0);
 const unavailable=await readApprovedOperatingProjection({query:async()=>[]} as never,model as never,account as never);
 assert.equal(unavailable.status,"UNAVAILABLE");
});

test("primaryOnly=true with employee=all queries only the 16 primary departmental ledgers",async()=>{
 const queriedTables:string[]=[];
 const fake={query:async(statement:string)=>{
  if(statement.includes("with latest_close"))return [];
  const match=statement.match(/from\s+([a-z0-9_]+)\s+r\)/i);
  if(match)queriedTables.push(match[1]);
  return [{summary:[{status:"OPEN",quantity:1,current:1,undated:0,training:0,unknown:1}],records:[]}];
 }};
 const result=await readEnterpriseBi(fake as never,{employeeId:"all",from:"2026-10-01",to:"2026-10-15",primaryOnly:true});
 assert.equal(result.departments.length,16);
 assert.equal(queriedTables.length,16);
 assert.ok(result.departments.every(d=>d.sources.length===1&&d.coverage.observed===1&&d.coverage.expected===1));
});

test("employee=all reuses bounded request-local SQL session and isolates single-source failures",async()=>{
 let sessionCalls=0;
 let requestedMaxClients=0;
 const queriedTables:string[]=[];
 const innerSql={query:async(statement:string)=>{
  if(statement.includes("with latest_close"))return [];
  const match=statement.match(/from\s+([a-z0-9_]+)\s+r\)/i);
  if(match){
   queriedTables.push(match[1]);
   if(match[1]==="vyndi_legal_register")throw new Error("simulated table failure");
  }
  return [{summary:[{status:"OPEN",quantity:2,current:2,undated:0,training:0,unknown:2}],records:[]}];
 }};
 const outerSql={
  query:async()=>{throw new Error("outer unpooled query should not be called when withSession exists");},
  withSession:async<T>(work:(s:typeof innerSql)=>Promise<T>,opts?:{maxClients?:number})=>{
   sessionCalls+=1;
   requestedMaxClients=opts?.maxClients??1;
   return work(innerSql);
  },
 };
 const result=await readEnterpriseBi(outerSql as never,{employeeId:"all",from:"2026-10-01",to:"2026-10-15"});
 assert.equal(sessionCalls,1);
 assert.ok(requestedMaxClients>=1&&requestedMaxClients<=4);
 assert.equal(result.departments.length,16);
 assert.equal(queriedTables.length,53);
 const risk=result.departments.find(d=>d.employeeId==="risk");
 assert.equal(risk?.status,"OBSERVED");
 assert.equal(risk?.coverage.observed,1);
 assert.equal(risk?.coverage.expected,2);
 assert.equal(risk?.coverage.status,"PARTIAL_OR_UNAVAILABLE");
 assert.deepEqual(result.departments.map(d=>d.employeeId),Object.keys(VYNDI_BI_DEPARTMENTS));
});
