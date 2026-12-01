import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { pendingMigrations } from './migration-plan.mjs';
import { seedCapabilityFixture } from './capability-test-fixture.mjs';
import pg from 'pg';

const dsn=process.env.A01_TEST_DATABASE_URL;
assert.ok(dsn,'Disposable PostgreSQL fixture required');
const url=new URL(dsn);
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.pathname,'/a01_test');
assert.equal(url.username,'a01_test');
assert.equal(url.port,'5432');
assert.equal(url.search,'');
const tables=['epr_inventory_ledger','epr_inventory_cost_ledger','epr_inventory_reservations','epr_production_job_card_lines','epr_production_job_cards','vyndi_purchase_orders','vyndi_sales_orders'];

test('current full schema + both unreleased A01 candidates, no business changes or authority promotion',async t=>{
 const db=new pg.Client({connectionString:dsn,statement_timeout:20000,connectionTimeoutMillis:5000});
 await db.connect();t.after(()=>db.end());
 const empty=await db.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname='public'");
 assert.equal(empty.rows[0].n,0,'Refuse non-empty database');
 const apply=async path=>{
  await db.query('BEGIN');
  try {await db.query(await readFile(path,'utf8'));await db.query('COMMIT');}
  catch(e){await db.query('ROLLBACK');throw new Error(path+': '+e.message,{cause:e});}
 };
 const migrations=pendingMigrations(await readdir('migrations'),[]);
 for(const m of migrations)await apply('migrations/'+m.path);
 console.log('Current root migrations applied: '+migrations.length);
 await seedCapabilityFixture(db,{operatingPlan:{testOnly:true}});
 const snapshot=async()=>Promise.all(tables.map(async table=>(await db.query("SELECT count(*)::int n,md5(coalesce(string_agg(to_jsonb(t)::text,',' ORDER BY to_jsonb(t)::text),'')) digest FROM public."+table+" t")).rows[0]));
 const before=await snapshot();
 const fixtures=(await readdir('scripts/fixtures/a01-candidate')).filter(n=>n.endsWith('.sql')).sort();
 assert.equal(fixtures.length,5);
 for(const name of fixtures)await apply('scripts/fixtures/a01-candidate/'+name);
 assert.deepEqual(await snapshot(),before,'candidate install must preserve every source row');
 const revision=async()=>Number((await db.query("SELECT revision FROM vyndi_vaos_authority.source_revision")).rows[0].revision);
 assert.equal(await revision(),0);
 const hooks=await db.query("SELECT tgrelid::regclass::text name,tgenabled FROM pg_trigger WHERE tgname='trg_vyndi_a01_source_revision' ORDER BY name");
 assert.deepEqual(hooks.rows.map(r=>r.name).sort(),[...tables].sort());
 assert.ok(hooks.rows.every(r=>r.tgenabled==='A'));
 await db.query('BEGIN');
 try{
  await db.query("UPDATE public.epr_production_job_cards SET updated_by=updated_by WHERE id='CAP-TEST-CARD-1'");
  assert.equal(await revision(),1);
 }finally{await db.query('ROLLBACK');}
 assert.equal(await revision(),0);
 assert.deepEqual(await snapshot(),before);
 const lines=await db.query("SELECT count(*)::int n FROM vyndi_a01_tenant_candidate.a01_reservation_tenant_lineage_candidate WHERE source_authority_verified OR production_write_authorized");
 assert.equal(lines.rows[0].n,0);
 const atp=await db.query("SELECT count(*)::int n FROM vyndi_vaos_authority.inventory_atp_hold_candidate WHERE source_completeness_verified OR action_authorized OR production_write_authorized");
 assert.equal(atp.rows[0].n,0);
 await db.query("CREATE ROLE a01_combined_untrusted NOLOGIN NOSUPERUSER NOBYPASSRLS");
 await db.query("SET ROLE a01_combined_untrusted");
 try {
  for(const relation of ['vyndi_vaos_authority.source_revision','vyndi_vaos_authority.inventory_atp_hold_candidate','vyndi_a01_tenant_candidate.a01_object_owner_candidates']) {
   await assert.rejects(db.query('SELECT * FROM '+relation),e=>e.code==='42501');
  }
 } finally {await db.query('RESET ROLE');}
 // A nullable CHECK expression must not allow an approved membership without evidence.
 await db.query("INSERT INTO vyndi_a01_tenant_candidate.company_candidates(tenant_id,legal_label) VALUES ('tenant_fixture','Synthetic')");
 await assert.rejects(db.query("INSERT INTO vyndi_a01_tenant_candidate.actor_memberships(tenant_id,db_role,membership_state,approval_sha256) VALUES ('tenant_fixture','a01_combined_untrusted','approved',NULL)"),e=>e.code==='23514');
 await assert.rejects(db.query("INSERT INTO vyndi_a01_tenant_candidate.source_ownership_candidates(tenant_id,entity_type,entity_id,attribution_state,provenance_sha256) VALUES ('tenant_fixture','inventory_ledger','fixture','observed',NULL)"),e=>e.code==='23514');
});
