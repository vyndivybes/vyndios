// Isolated protocol candidate only. Never import in a production route.
import assert from 'node:assert/strict';
import {createHash,verify} from 'node:crypto';

export const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Expected witness must come from a separate authorized source read, not a page.
// Keys are canonical ASCII fixture IDs, ordered using SQL COLLATE "C".
export function verifyPageSet(pages,expected,publicKey){
 const records=[];
 let cursor=null;
 assert.ok(Array.isArray(pages)&&pages.length>0&&pages.length<=100);
 assert.ok(Number.isSafeInteger(expected.count)&&expected.count>0&&expected.count<=10000);
 for(const [i,page] of pages.entries()){
  const {body,signature}=page;
  assert.equal(typeof body,'string');
  assert.ok(verify('sha256',Buffer.from(body),{key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64url')),'signature invalid');
  const p=JSON.parse(body);
  assert.deepEqual(p.context,expected.context,'scope/revision/nonce/source mismatch');
  assert.equal(p.count,expected.count);
  assert.equal(p.sourceDigest,expected.sourceDigest);
  assert.equal(p.page,i);
  assert.equal(p.after,cursor);
  assert.equal(p.sourceCompletenessVerified,false);
  assert.equal(p.productionWriteAuthorized,false);
  assert.ok(Array.isArray(p.records)&&p.records.length>0&&p.records.length<=100);
  for(const row of p.records){
   assert.match(row.id,/^[A-Z0-9-]+$/);
   assert.ok(cursor===null||row.id>cursor,'duplicate or unordered key');
   cursor=row.id;
   records.push(row);
  }
  assert.equal(p.next,p.hasMore?cursor:null);
  assert.equal(p.hasMore,records.length<expected.count);
  assert.equal(p.hasMore,i<pages.length-1);
 }
 assert.equal(records.length,expected.count);
 assert.equal(digest(records),expected.sourceDigest,'independent full-scope digest mismatch');
 return {pageSetVerified:true,count:records.length,sourceCompletenessVerified:false,productionWriteAuthorized:false};
}
