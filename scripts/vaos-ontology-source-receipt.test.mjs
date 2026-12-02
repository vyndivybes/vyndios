import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import {createOntologyReadReceipt} from '../src/lib/vaos-ontology-read-receipt.ts';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const asOf='2026-11-05T04:00:00.000Z';
const sample={sourceKind:'inventory',records:[{sku:'A',unit:'pcs',quantity_balance:2}],sourceCount:1,limit:100,asOf};
test('full source observation cannot certify independent completeness or CDC revision',async()=>{
 const v=await createOntologyReadReceipt(sample);assert.equal(v.complete,true);assert.equal(v.sourceCompletenessVerified,false);
 assert.equal(v.sourceRevisionAuthority,'CONTENT_DIGEST_ONLY');assert.equal(v.asOfAuthority,'EXTRACT_TIME_NOT_SOURCE_CHANGE_TIME');
 assert.equal(v.readOnly,true);assert.equal(v.productionWriteAuthorized,false);assert.match(v.sourceRevision,/^[a-f0-9]{64}$/);
});
test('bounded partial read retains explicit hasMore and no inferred completeness',async()=>{
 const v=await createOntologyReadReceipt({...sample,sourceCount:2});assert.equal(v.complete,false);assert.equal(v.hasMore,true);
});
test('empty shortage extract remains an observation, not a PO authorization',async()=>{
 const v=await createOntologyReadReceipt({sourceKind:'shortages',records:[],sourceCount:0,limit:100,asOf});
 assert.equal(v.complete,true);assert.equal(v.sourceCompletenessVerified,false);assert.equal(v.actionAuthorized,false);
});
test('canonical digest detects stock changes, ignores object property ordering',async()=>{
 const a=await createOntologyReadReceipt(sample);
 const b=await createOntologyReadReceipt({...sample,records:[{quantity_balance:2,unit:'pcs',sku:'A'}]});
 const c=await createOntologyReadReceipt({...sample,records:[{quantity_balance:3,unit:'pcs',sku:'A'}]});
 assert.equal(a.sourceRevision,b.sourceRevision);assert.notEqual(a.sourceRevision,c.sourceRevision);
});
test('rejects impossible dates, counts and source claims',async()=>{
 for(const x of [{...sample,sourceCount:0},{...sample,sourceCount:-1},{...sample,sourceCount:1.5},
 {...sample,limit:101},{...sample,records:null},{...sample,sourceKind:'unsupported'},
 {...sample,asOf:'2026-02-30T04:00:00.000Z'}])await assert.rejects(()=>createOntologyReadReceipt(x));
});
test('signed VYNDI bridge uses single-statement inventory and shortage source coverage',async()=>{
 const code=await readFile(resolve(root,'src/routes/api/vaos/bridge.ts'),'utf8');
 assert.match(code,/createOntologyReadReceipt/);
 assert.match(code,/WITH eligible AS MATERIALIZED/g);
 assert.match(code,/count\(\*\)::integer FROM eligible/g);
 assert.match(code,/job_card_id,job_card_line_id/);
 assert.match(code,/sourceKind:"inventory"/);
 assert.match(code,/sourceKind:"shortages"/);
 assert.match(code,/write_execution_not_commissioned/);
});

test("open purchase orders use signed, bounded, status-scoped content receipts",async()=>{
 const scope="vyndi_purchase_orders:open_status_v1";
 const a=await createOntologyReadReceipt({sourceKind:"purchaseOrders",
  records:[{id:"PO-1",status:"draft",record_revision:2,sku:"A"}],sourceCount:1,
  limit:100,asOf:"2026-11-05T04:00:00.000Z"});
 assert.equal(a.sourceScope,scope);assert.equal(a.complete,true);
 assert.equal(a.sourceCompletenessVerified,false);
 assert.equal(a.readOnly,true);assert.equal(a.actionAuthorized,false);
 assert.equal(a.productionWriteAuthorized,false);
});
test("purchase-order bridge is GET-equivalent signed read only, with bounded exact SQL count",async()=>{
 const source=await readFile(resolve(root,"src/routes/api/vaos/bridge.ts"),"utf8");
 const block=source.split('if (actionType === "PROCUREMENT.OBSERVE_OPEN_POS") {')[1].split('if (actionType === "INVENTORY.OBSERVE_STOCK")')[0];
 assert.match(block,/FROM vyndi_purchase_orders/);
 assert.match(block,/WHERE p\.status IN/);
 assert.match(block,/LIMIT \$1/);
 assert.match(block,/count\(\*\)::integer FROM eligible/);
 assert.match(block,/sourceKind:"purchaseOrders"/);
 assert.match(source,/"PROCUREMENT.OBSERVE_OPEN_POS": "procurement"/);
 assert.match(source,/write_execution_not_commissioned/);
});


test("A01 open PO query uses canonical database-constrained status part_received, never unknown partially_received",async()=>{
 const source=await readFile(resolve(root,"src/routes/api/vaos/bridge.ts"),"utf8");
 const part=source.split('if (actionType === "PROCUREMENT.OBSERVE_OPEN_POS") {')[1]
  ?.split('if (actionType === "INVENTORY.OBSERVE_STOCK")')[0];
 assert.ok(part,"signed open-PO read route missing");
 const match=/WHERE p\.status IN \(([^)]+)\)/i.exec(part);
 assert.ok(match,"explicit scoped PO status predicate required");
 const statuses=match[1].match(/'[^']+'/g)?.map(s=>s.slice(1,-1))??[];
 assert.deepEqual(statuses,["draft","pending_approval","approved","issued","part_received"],
  "must match public.vyndi_purchase_orders_status_check; no cancelled/received orders");
 assert.ok(!part.includes("'partially_received'"),"this value is not a legal DB status");
});

test("A01 external count witness SQL is read-only, scoped, and uses exact same canonical PO statuses",async()=>{
 const sql=await readFile(resolve(root,"scripts/vaos-a01-external-count-witness.sql"),"utf8");
 assert.match(sql,/inventory_scope AS MATERIALIZED/);
 assert.match(sql,/q\.venture=v\.venture/);
 assert.match(sql,/vyndi_live_job_card_requirements/);
 assert.match(sql,/vyndi_purchase_orders/);
 assert.match(sql,/p\.status IN \('draft','pending_approval','approved','issued','part_received'\)/);
 assert.doesNotMatch(sql,/\b(?:INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|TRUNCATE|GRANT|EXECUTE)\b/i);
 assert.match(sql,/witness_observed_at/);
 assert.match(sql,/COUNT\(\*\)/i);
});


// A01 fail-closed canonical identity regression: duplicate or missing source IDs
// must not be silently accepted as a complete bounded business observation.
test("A01 rejects duplicate canonical stock identities",async()=>{
 await assert.rejects(()=>createOntologyReadReceipt({...sample,records:[
  {sku:"A",unit:"pcs",quantity_balance:2},{sku:"A",unit:"pcs",quantity_balance:3}
 ],sourceCount:2}),/VYNDI_ONTOLOGY_SOURCE_RECEIPT_INVALID/);
});
test("A01 retains distinct stock units under the same SKU",async()=>{
 const v=await createOntologyReadReceipt({...sample,records:[
  {sku:"A",unit:"pcs",quantity_balance:2},{sku:"A",unit:"kg",quantity_balance:4}
 ],sourceCount:2});
 assert.equal(v.complete,true);assert.equal(v.sourceCompletenessVerified,false);
});
test("A01 rejects missing purchase order identity",async()=>{
 await assert.rejects(()=>createOntologyReadReceipt({...sample,sourceKind:"purchaseOrders",
  records:[{status:"draft",sku:"A"}],sourceCount:1}),/VYNDI_ONTOLOGY_SOURCE_RECEIPT_INVALID/);
});
test("A01 rejects repeated shortage job-card line even across parent job cards",async()=>{
 await assert.rejects(()=>createOntologyReadReceipt({...sample,sourceKind:"shortages",
  records:[
   {job_card_id:"J1",job_card_line_id:"L1",sku:"A"},
   {job_card_id:"J2",job_card_line_id:"L1",sku:"B"}
  ],sourceCount:2}),/VYNDI_ONTOLOGY_SOURCE_RECEIPT_INVALID/);
});
test("A01 rejects zero-page response when source count is nonzero",async()=>{
 await assert.rejects(()=>createOntologyReadReceipt({...sample,sourceKind:"purchaseOrders",
  records:[],sourceCount:47}),/VYNDI_ONTOLOGY_SOURCE_RECEIPT_INVALID/);
});
test("A01 valid PO observation stays content-digest-only and not autonomous",async()=>{
 const v=await createOntologyReadReceipt({...sample,sourceKind:"purchaseOrders",
  records:[{id:"PO-1",status:"draft"}],sourceCount:1});
 assert.equal(v.sourceRevisionAuthority,"CONTENT_DIGEST_ONLY");
 assert.equal(v.sourceCompletenessVerified,false);
 assert.equal(v.actionAuthorized,false);
});


test("A01 database content fingerprints are observations, never CDC or independent source certification",async()=>{
 const enriched=await createOntologyReadReceipt({...sample,
  sourceScopeFingerprint:"a".repeat(64),sourceMvccSnapshot:"3423242:3423242:"});
 assert.equal(enriched.sourceScopeFingerprint,"a".repeat(64));
 assert.equal(enriched.sourceMvccSnapshot,"3423242:3423242:");
 assert.equal(enriched.sourceFingerprintAuthority,"SAME_STATEMENT_SQL_CONTENT_DIGEST");
 assert.equal(enriched.sourceSnapshotAuthority,"PG_MVCC_SNAPSHOT_NOT_SOURCE_REVISION");
 assert.equal(enriched.sourceRevisionAuthority,"CONTENT_DIGEST_ONLY");
 assert.equal(enriched.sourceCompletenessVerified,false);
 assert.equal(enriched.actionAuthorized,false);
 for(const extra of [
  {sourceScopeFingerprint:"a".repeat(64)},
  {sourceMvccSnapshot:"3423242:3423242:"},
  {sourceScopeFingerprint:"0".repeat(20),sourceMvccSnapshot:"3423242:3423242:"},
  {sourceScopeFingerprint:"a".repeat(64),sourceMvccSnapshot:"not-a-snapshot"},
  {sourceScopeFingerprint:"a".repeat(64),sourceMvccSnapshot:"7:3:"},
 ])await assert.rejects(()=>createOntologyReadReceipt({...sample,...extra}),
  /VYNDI_ONTOLOGY_SOURCE_RECEIPT_INVALID/);
});
test("A01 signed bridge builds per-scope fingerprints and MVCC token from same SQL statement",async()=>{
 const bridge=await readFile(resolve(root,"src/routes/api/vaos/bridge.ts"),"utf8");
 const segments=[
  bridge.split('if (actionType === "PROCUREMENT.OBSERVE_SHORTAGE") {')[1]
   .split('if (actionType === "PROCUREMENT.OBSERVE_OPEN_POS")')[0],
  bridge.split('if (actionType === "PROCUREMENT.OBSERVE_OPEN_POS") {')[1]
   .split('if (actionType === "INVENTORY.OBSERVE_STOCK")')[0],
  bridge.split('if (actionType === "INVENTORY.OBSERVE_STOCK") {')[1]
   .split('if (actionType === "PRODUCTION.OBSERVE_WIP")')[0]
 ];
 const stockSql=await readFile(resolve(root,'src/lib/vaos-venture-inventory-shadow.mjs'),'utf8');
 for(const [index,part] of segments.entries()){
  const sql=index===2?stockSql:part;
  assert.match(sql,/sha256\(convert_to\(/);
  assert.match(sql,/pg_current_snapshot\(\)::text/i);
  assert.match(part,/sourceScopeFingerprint:snapshot\.scope_fingerprint/);
  assert.match(part,/sourceMvccSnapshot:snapshot\.source_mvcc_snapshot/);
  assert.match(part,/sourceCount:Number\(snapshot\.source_count\)/);
 }
});
test("A01 independent direct database witness has SAME statement scope digests, no mutation, no source-certification assertions",async()=>{
 const sql=await readFile(resolve(root,"scripts/vaos-a01-external-count-witness.sql"),"utf8");
 for(const term of ["inventory_scope","shortage_scope","purchase_order_scope",
  "inventory_fingerprint","shortage_fingerprint","purchase_order_fingerprint",
  "pg_current_snapshot()","sha256(convert_to("])
  assert.ok(sql.includes(term),term);
 assert.match(sql,/source_revision_certified/);
 assert.match(sql,/source_revision_certified\s*[,\)]?/i);
 assert.match(sql,/false AS source_revision_certified/i);
 assert.match(sql,/WHERE p\.status IN \('draft','pending_approval','approved','issued','part_received'\)/);
 assert.doesNotMatch(sql,/\b(?:INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|TRUNCATE|GRANT|EXECUTE)\b/i);
});

test('venture inventory receipt keeps same SKU and unit separate and rejects missing or duplicate venture identities',async()=>{
 const a={venture:'A',sku:'S',unit:'ea',quantity_balance:12};const b={...a,venture:'B',quantity_balance:-7};
 const input={...sample,inventoryScope:'vyndi_inventory_by_venture:observation_v2',records:[a,b],sourceCount:2};
 const v=await createOntologyReadReceipt(input);assert.equal(v.sourceScope,'vyndi_inventory_by_venture:observation_v2');assert.equal(v.sourceCount,2);assert.equal(v.actionAuthorized,false);
 for(const records of [[a,a],[a,{sku:'S',unit:'ea'}],[a,{...b,venture:' '}]])await assert.rejects(()=>createOntologyReadReceipt({...input,records}));
 await assert.rejects(()=>createOntologyReadReceipt({...sample,records:[a]}));
});

test('same-statement database revision is separately bound to exact source content and scope',async()=>{
 const input={...sample,sourceScopeFingerprint:'a'.repeat(64),sourceMvccSnapshot:'7:7:',databaseGeneration:'12345678-1234-4234-8234-123456789abc',databaseRevision:'0'};
 const a=await createOntologyReadReceipt(input);
 assert.equal(a.databaseRevisionWitness.generationId,input.databaseGeneration);
 assert.equal(a.databaseRevisionWitness.revision,'0');
 assert.equal(a.databaseRevisionWitness.authority,'TRANSACTIONAL_SOURCE_COUNTER_OBSERVED');
 assert.match(a.databaseRevisionWitness.bindingSha256,/^[a-f0-9]{64}$/);
 const b=await createOntologyReadReceipt({...input,databaseRevision:'1'});
 assert.equal(a.sourceRevision,b.sourceRevision);
 assert.notEqual(a.databaseRevisionWitness.bindingSha256,b.databaseRevisionWitness.bindingSha256);
 for(const extra of [{databaseGeneration:undefined},{databaseRevision:undefined},{databaseRevision:'01'},{databaseRevision:'-1'},{databaseRevision:'9223372036854775808'},{databaseGeneration:'invalid'},{sourceScopeFingerprint:undefined,sourceMvccSnapshot:undefined}])
  await assert.rejects(()=>createOntologyReadReceipt({...input,...extra}),/VYNDI_ONTOLOGY_SOURCE_RECEIPT_INVALID/);
 assert.equal(a.sourceCompletenessVerified,false);
 assert.equal(a.productionWriteAuthorized,false);
});
test('all three bridge queries project the database witness in the SAME statement',async()=>{
 const code=await readFile(resolve(root,'src/routes/api/vaos/bridge.ts'),'utf8');
 assert.match(code,/vyndi_vaos_authority\.source_revision/);
 assert.equal((code.match(/databaseGeneration:snapshot\.database_generation/g)||[]).length,3);
 assert.equal((code.match(/databaseRevision:snapshot\.database_revision/g)||[]).length,3);
 assert.match(code,/SELECT q\.\*,\s*\$\{A01_DATABASE_REVISION_COLUMNS\}/);
});
