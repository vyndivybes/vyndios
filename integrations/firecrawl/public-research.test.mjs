import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicResearchReader } from './public-research.mjs';

const actor={id:'test-actor'};
const sourceId='firecrawl-docs';
const url='https://docs.firecrawl.dev/';
function fixture(overrides={}){
 let calls=0, reservations=0;
 const reader=createPublicResearchReader({
  authorize:async()=>true,
  reserve:async()=>{reservations++;return true},
  resolveKey:async()=> 'test-only-key',
  fetchImpl:async(endpoint,opts)=>{
   calls++;
   assert.equal(endpoint,'https://api.firecrawl.dev/v2/scrape');
   const body=JSON.parse(opts.body);
   assert.equal(body.url,url);
   assert.equal(body.proxy,'basic');
   assert.deepEqual(body.parsers,[]);
   assert.equal(body.skipTlsVerification,false);
   assert.equal(body.storeInCache,false);
   assert.equal(opts.redirect,'error');
   return new Response(JSON.stringify({success:true,data:{markdown:'Public evidence',metadata:{sourceURL:url,url,statusCode:200,contentType:'text/html'}}}),{headers:{'content-type':'application/json'}});
  },...overrides
 });
 return {reader,counts:()=>({calls,reservations})};
}
test('retrieves bounded public evidence, never grants action authority',async()=>{
 const f=fixture();const result=await f.reader({actor,sourceId});
 assert.equal(result.markdown,'Public evidence');
 assert.equal(result.sourceUrl,url);
 assert.equal(result.actionAuthorized,false);
 assert.equal(result.evidenceClass,'UNVERIFIED_EXTERNAL_CONTEXT');
 assert.deepEqual(f.counts(),{calls:1,reservations:1});
});
test('rejects arbitrary source identifiers before spending credits',async()=>{
 const f=fixture();
 await assert.rejects(()=>f.reader({actor,sourceId:'https://private.example/secret'}),/SOURCE_DENIED/);
 assert.deepEqual(f.counts(),{calls:0,reservations:0});
});
test('denies unauthorized actor before quota or network',async()=>{
 const f=fixture({authorize:async()=>false});
 await assert.rejects(()=>f.reader({actor,sourceId}),/ACTOR_DENIED/);
 assert.deepEqual(f.counts(),{calls:0,reservations:0});
});
test('exhausted quota stops the request',async()=>{
 const f=fixture({reserve:async()=>false});
 await assert.rejects(()=>f.reader({actor,sourceId}),/QUOTA_HOLD/);
 assert.equal(f.counts().calls,0);
});
test('missing credential fails closed before reserving',async()=>{
 const f=fixture({resolveKey:async()=>null});
 await assert.rejects(()=>f.reader({actor,sourceId}),/CREDENTIAL_HOLD/);
 assert.deepEqual(f.counts(),{calls:0,reservations:0});
});
test('rejects provider redirect or inconsistent provenance',async()=>{
 const f=fixture({fetchImpl:async()=>new Response(JSON.stringify({success:true,data:{markdown:'wrong',metadata:{sourceURL:url,url:'https://other.example/',statusCode:200,contentType:'text/html'}}}),{headers:{'content-type':'application/json'}})});
 await assert.rejects(()=>f.reader({actor,sourceId}),/EVIDENCE_HOLD/);
});
test('provider failure is terminal and does not retry or return secret',async()=>{
 let attempts=0;const f=fixture({fetchImpl:async()=>{attempts++;throw new Error('test-only-key')}});
 await assert.rejects(()=>f.reader({actor,sourceId}),{message:'FIRECRAWL_TRANSPORT_HOLD'});
 assert.equal(attempts,1);
});
test('fails closed when required ports are absent',()=>{
 assert.throws(()=>createPublicResearchReader(),/PORTS_REQUIRED/);
});
