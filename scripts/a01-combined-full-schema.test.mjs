import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { pendingMigrations } from './migration-plan.mjs';
import { seedCapabilityFixture } from './capability-test-fixture.mjs';
import pg from 'pg';
import {generateKeyPairSync,sign,randomUUID} from 'node:crypto';
import {digest,verifyPageSet} from './fixtures/a01-candidate/signed-page-proof.mjs';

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
 const installed=(await db.query("SELECT generation_id,revision::text FROM vyndi_vaos_authority.source_revision WHERE source_key='A01_ONTOLOGY_V1'")).rows[0];
 assert.ok(installed?.generation_id,'deployable root migrations must establish the forward revision witness');
 assert.equal(installed.revision,'0','no fabricated historical revision');
 assert.equal(await readFile('migrations/0220_a01_forward_source_revision.sql','utf8'),await readFile('scripts/fixtures/a01-candidate/0196_vaos_source_revision_witness.sql','utf8'),'production and rehearsed witness must be byte-identical');
 await seedCapabilityFixture(db,{operatingPlan:{testOnly:true}});
 const snapshot=async()=>Promise.all(tables.map(async table=>(await db.query("SELECT count(*)::int n,md5(coalesce(string_agg(to_jsonb(t)::text,',' ORDER BY to_jsonb(t)::text),'')) digest FROM public."+table+" t")).rows[0]));
 const before=await snapshot();
 const seedRevision=Number((await db.query("SELECT revision FROM vyndi_vaos_authority.source_revision")).rows[0].revision);
 const fixtures=(await readdir('scripts/fixtures/a01-candidate')).filter(n=>n.endsWith('.sql')).sort();
 assert.equal(fixtures.length,5);
 for(const name of fixtures)await apply('scripts/fixtures/a01-candidate/'+name);
 assert.deepEqual(await snapshot(),before,'candidate install must preserve every source row');
 await t.test('migrated private shadow exposes aggregates only to a separately authenticated narrow login',async()=>{
  const install=await readFile('scripts/a01-provision-shadow-reader.sql','utf8');
  await db.query(install);
  await db.query("CREATE ROLE a01_shadow_fixture_login LOGIN PASSWORD 'a01_shadow_fixture_only' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; GRANT vyndi_a01_shadow_reader TO a01_shadow_fixture_login");
  const loginUrl=new URL(dsn);
  loginUrl.username='a01_shadow_fixture_login';loginUrl.password='a01_shadow_fixture_only';
  const reader=new pg.Client({connectionString:loginUrl.toString(),connectionTimeoutMillis:3000,statement_timeout:7000});
  await reader.connect();
  try{
   assert.equal((await reader.query('SELECT current_user AS actor')).rows[0].actor,'a01_shadow_fixture_login');
   const observed=(await reader.query('SELECT * FROM vyndi_a01_shadow.source_observation')).rows[0];
   assert.equal(observed.eligible_job_cards,4);
   assert.equal(observed.status,'HOLD');
   assert.equal(observed.read_only,true);
   assert.equal(observed.tenant_identity_verified,false);
   assert.equal(observed.source_completeness_verified,false);
   assert.equal(observed.production_write_authorized,false);
   assert.match(observed.open_po_content_sha256,/^[a-f0-9]{64}$/);
   assert.ok(!JSON.stringify(observed).includes('CAP-TEST-CARD'));
   for(const table of tables){
    await assert.rejects(reader.query('SELECT * FROM public.'+table),e=>e.code==='42501');
   }
   await assert.rejects(reader.query('SELECT * FROM public."user"'),e=>e.code==='42501');
   await assert.rejects(reader.query('UPDATE public.epr_production_job_cards SET updated_by=updated_by'),e=>e.code==='42501');
   await assert.rejects(reader.query('SELECT * FROM vyndi_vaos_authority.source_revision'),e=>e.code==='42501');
   await assert.rejects(reader.query('SET ROLE a01_test'),e=>e.code==='42501');
   const perms=(await reader.query("SELECT rolsuper,rolcreaterole,rolcreatedb,rolreplication,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows[0];
   assert.ok(Object.values(perms).every(x=>x===false));
   await db.query('REVOKE vyndi_a01_shadow_reader FROM a01_shadow_fixture_login');
   await assert.rejects(reader.query('SELECT * FROM vyndi_a01_shadow.source_observation'),e=>e.code==='42501');
  }finally{await reader.end();}
 });
 const revision=async()=>Number((await db.query("SELECT revision FROM vyndi_vaos_authority.source_revision")).rows[0].revision);
 assert.equal(await revision(),seedRevision);
 const hooks=await db.query("SELECT tgrelid::regclass::text name,tgenabled FROM pg_trigger WHERE tgname='trg_vyndi_a01_source_revision' ORDER BY name");
 assert.deepEqual(hooks.rows.map(r=>r.name).sort(),[...tables].sort());
 assert.ok(hooks.rows.every(r=>r.tgenabled==='A'));
 await db.query('BEGIN');
 try{
  await db.query("UPDATE public.epr_production_job_cards SET updated_by=updated_by WHERE id='CAP-TEST-CARD-1'");
  assert.equal(await revision(),seedRevision+1);
 }finally{await db.query('ROLLBACK');}
 assert.equal(await revision(),seedRevision);
 assert.deepEqual(await snapshot(),before);

 await t.test('real-schema concurrent writes serialize, abort and keep pinned reads coherent',async()=>{
  const connect=async()=>{
   const c=new pg.Client({connectionString:dsn,statement_timeout:8000,connectionTimeoutMillis:3000});
   await c.connect();return c;
  };
  const a=await connect(),b=await connect();
  const update=(c,id,actor)=>c.query("UPDATE public.epr_production_job_cards SET updated_by=$2 WHERE id=$1",[id,actor]);
  const probe=async c=>(await c.query("SELECT revision::text AS revision,(SELECT updated_by FROM public.epr_production_job_cards WHERE id='CAP-TEST-CARD-1') AS actor1,(SELECT updated_by FROM public.epr_production_job_cards WHERE id='CAP-TEST-CARD-2') AS actor2,(SELECT updated_by FROM public.epr_production_job_cards WHERE id='CAP-TEST-CARD-3') AS actor3 FROM vyndi_vaos_authority.source_revision")).rows[0];
  const waitBlocked=async()=>{
   for(let i=0;i<60;i++){
    if((await db.query("SELECT pg_blocking_pids($1::int) AS blockers",[b.processID])).rows[0].blockers.includes(a.processID))return;
    await new Promise(resolve=>setTimeout(resolve,50));
   }
   throw Error('Second real-schema writer did not wait on the source revision transaction');
  };
  let pending;
  try{
   const start=await probe(db);
   await a.query('BEGIN');
   await update(a,'CAP-TEST-CARD-1','a01-synthetic-writer-a');
   await b.query('BEGIN');
   pending=update(b,'CAP-TEST-CARD-2','a01-synthetic-writer-b').then(value=>({value}),error=>({error}));
   await waitBlocked();
   assert.deepEqual(await probe(db),start,'uncommitted business data and revision must remain invisible');
   await a.query('COMMIT');
   const first=await probe(db);
   assert.equal(BigInt(first.revision),BigInt(start.revision)+1n);
   assert.equal(first.actor1,'a01-synthetic-writer-a');
   assert.equal(first.actor2,start.actor2);
   const second=await pending;
   if(second.error)throw second.error;
   await b.query('COMMIT');
   const committed=await probe(db);
   assert.equal(BigInt(committed.revision),BigInt(first.revision)+1n);
   assert.equal(committed.actor2,'a01-synthetic-writer-b');
   await a.query('BEGIN');
   await update(a,'CAP-TEST-CARD-3','a01-synthetic-abort');
   await b.query('BEGIN');
   await b.query("SET LOCAL lock_timeout='125ms'");
   await assert.rejects(update(b,'CAP-TEST-CARD-2','a01-synthetic-timeout'),e=>e.code==='55P03');
   await b.query('ROLLBACK');
   await a.query('ROLLBACK');
   assert.deepEqual(await probe(db),committed,'aborted and timed-out writes must not publish business data or revision');
   await a.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
   const pinned=await probe(a);
   await update(b,'CAP-TEST-CARD-3','a01-synthetic-new-commit');
   assert.deepEqual(await probe(a),pinned,'pinned business rows and revision must remain coherent');
   const fresh=await probe(db);
   assert.equal(BigInt(fresh.revision),BigInt(pinned.revision)+1n);
   assert.equal(fresh.actor3,'a01-synthetic-new-commit');
  }finally{
   await a.query('ROLLBACK').catch(()=>{});
   if(pending)await pending;
   await b.query('ROLLBACK').catch(()=>{});
   await Promise.allSettled([a.end(),b.end()]);
  }
 });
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
 await t.test('full-schema two-tenant read isolation and immediate revocation',async()=>{
  const schema='vyndi_a01_tenant_candidate',h='a'.repeat(64);
  await db.query("CREATE ROLE a01_full_alpha NOLOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE a01_full_beta NOLOGIN NOSUPERUSER NOBYPASSRLS");
  for(const [tenant,role,id] of [['tenant_full_alpha','a01_full_alpha','same-sku-alpha'],['tenant_full_beta','a01_full_beta','same-sku-beta']]){
   await db.query("INSERT INTO "+schema+".company_candidates(tenant_id,legal_label) VALUES ($1,'Synthetic tenant')",[tenant]);
   await db.query("INSERT INTO "+schema+".actor_memberships(tenant_id,db_role,membership_state,approval_sha256) VALUES ($1,$2,'approved',$3)",[tenant,role,h]);
   await db.query("INSERT INTO "+schema+".source_ownership_candidates(tenant_id,entity_type,entity_id,attribution_state,provenance_sha256) VALUES ($1,'inventory_ledger',$2,'observed',$3)",[tenant,id,h]);
   await db.query("INSERT INTO "+schema+".a01_membership_events(tenant_id,principal_id,event_type,evidence_digest,approved_by) VALUES ($1,$2,'GRANT',$3,'fixture-checker')",[tenant,role,h]);
  }
  await db.query("GRANT USAGE ON SCHEMA "+schema+" TO a01_full_alpha,a01_full_beta; GRANT SELECT ON "+schema+".actor_memberships,"+schema+".source_ownership_candidates,"+schema+".visible_ownership_candidates,"+schema+".a01_membership_events TO a01_full_alpha,a01_full_beta");
  const observe=async(role,forged)=>{
   await db.query('SET ROLE '+role);
   try{
    await db.query("SELECT set_config('app.tenant_id',$1,false)",[forged]);
    await assert.rejects(db.query("UPDATE "+schema+".actor_memberships SET membership_state='approved'"),e=>e.code==='42501');
    return (await db.query("SELECT tenant_id,entity_id,source_completeness_verified,business_write_authorized FROM "+schema+".visible_ownership_candidates ORDER BY entity_id")).rows;
   }finally{await db.query('RESET ROLE');}
  };
  const alpha={tenant_id:'tenant_full_alpha',entity_id:'same-sku-alpha',source_completeness_verified:false,business_write_authorized:false};
  const beta={tenant_id:'tenant_full_beta',entity_id:'same-sku-beta',source_completeness_verified:false,business_write_authorized:false};
  assert.deepEqual(await observe('a01_full_alpha','tenant_full_beta'),[alpha]);
  assert.deepEqual(await observe('a01_full_beta','tenant_full_alpha'),[beta]);
  await db.query("INSERT INTO "+schema+".a01_membership_events(tenant_id,principal_id,event_type,evidence_digest,approved_by) VALUES ('tenant_full_alpha','a01_full_alpha','REVOKE',$1,'fixture-checker')",[h]);
  assert.deepEqual(await observe('a01_full_alpha','tenant_full_alpha'),[]);
  assert.deepEqual(await observe('a01_full_beta','tenant_full_alpha'),[beta]);
 });

 await t.test('137 actual synthetic sales orders: signed keyset pages reject scope, tampering, gaps and revision drift',async()=>{
  const source='SYNTHETIC-PAGINATION-ONLY';
  for(const [prefix,count] of [['A01-PAGE-A-',137],['A01-PAGE-B-',3]]){
   for(let i=1;i<=count;i++){
    const id=prefix+String(i).padStart(4,'0');
    await db.query("select * from save_vyndi_sales_order($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14)",[id,6,'aluminium',1,1.25,'direct','confirmed','core','core-tiagra','TEST ONLY pagination',JSON.stringify({}),source,'cap-test-maker','operations']);
   }
  }
  const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const wrap=p=>{const body=JSON.stringify(p);return {body,signature:sign('sha256',Buffer.from(body),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')}};
  const readVersion=async()=> (await db.query("SELECT generation_id,revision::text FROM vyndi_vaos_authority.source_revision WHERE source_key='A01_ONTOLOGY_V1'")).rows[0];
  // Fixture-only scope, NOT a production tenant membership or VAOS signing key.
  const pattern='A01-PAGE-A-%';
  const context={tenant:'fixture-alpha',query:'fixture-sales-orders-v1',nonce:randomUUID(),sourceSha:process.env.GITHUB_SHA||'local-fixture',...await readVersion()};
  const complete=(await db.query("SELECT id,revision,status FROM public.vyndi_sales_orders WHERE id LIKE $1 ORDER BY id COLLATE \"C\"",[pattern])).rows;
  assert.equal(complete.length,137);
  const expected={context,count:complete.length,sourceDigest:digest(complete)};
  let after=null;
  const pages=[];
  while(true){
   assert.deepEqual(await readVersion(),{generation_id:context.generation_id,revision:context.revision});
   const window=(await db.query("SELECT id,revision,status FROM public.vyndi_sales_orders WHERE id LIKE $1 AND ($2::text IS NULL OR id COLLATE \"C\" > $2 COLLATE \"C\") ORDER BY id COLLATE \"C\" LIMIT 101",[pattern,after])).rows;
   const records=window.slice(0,100),hasMore=window.length>100;
   const next=hasMore?records.at(-1).id:null;
   pages.push(wrap({context,count:expected.count,sourceDigest:expected.sourceDigest,page:pages.length,after,records,hasMore,next,sourceCompletenessVerified:false,productionWriteAuthorized:false}));
   if(!hasMore)break;
   after=next;
  }
  assert.equal(pages.length,2);
  assert.deepEqual(pages.map(p=>JSON.parse(p.body).records.length),[100,37]);
  assert.deepEqual(verifyPageSet(pages,expected,keys.publicKey),{pageSetVerified:true,count:137,sourceCompletenessVerified:false,productionWriteAuthorized:false});
  const modify=(index,fn)=>pages.map((p,i)=>i===index?wrap(fn(JSON.parse(p.body))):p);
  assert.throws(()=>verifyPageSet(pages.slice(0,1),expected,keys.publicKey));
  assert.throws(()=>verifyPageSet([...pages].reverse(),expected,keys.publicKey));
  assert.throws(()=>verifyPageSet([pages[0],pages[0]],expected,keys.publicKey));
  assert.throws(()=>verifyPageSet(modify(1,p=>({...p,context:{...p.context,tenant:'fixture-beta'}})),expected,keys.publicKey));
  assert.throws(()=>verifyPageSet(modify(1,p=>({...p,records:p.records.slice(1)})),expected,keys.publicKey));
  assert.throws(()=>verifyPageSet(modify(1,p=>({...p,records:[...p.records.slice(0,-1),{...p.records.at(-1),status:'tampered'}]})),expected,keys.publicKey));
  assert.throws(()=>verifyPageSet([{...pages[0],body:pages[0].body+' '},pages[1]],expected,keys.publicKey));
  assert.throws(()=>verifyPageSet(pages,{...expected,context:{...context,nonce:randomUUID()}},keys.publicKey));
  assert.throws(()=>verifyPageSet(pages,expected,generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey));
  await db.query("UPDATE public.vyndi_sales_orders SET id=id WHERE id='A01-PAGE-A-0001'");
  const changed=await readVersion();
  assert.ok(BigInt(changed.revision)>BigInt(context.revision));
  assert.throws(()=>verifyPageSet(pages,{...expected,context:{...context,...changed}},keys.publicKey));
 });

});
