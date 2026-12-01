// Candidate server-side reader. No automatic routing or production activation.
const ENDPOINT='https://api.firecrawl.dev/v2/scrape';
const SOURCES=Object.freeze({
 'firecrawl-docs':'https://docs.firecrawl.dev/',
 'bis-home':'https://www.bis.gov.in/',
 'worldbank-india':'https://www.worldbank.org/en/country/india'
});
const LIMIT=200000;
const fail=code=>new Error(code);
async function readBounded(response){
 if(!response.body?.getReader)throw fail('FIRECRAWL_RESPONSE_HOLD');
 const reader=response.body.getReader(),decoder=new TextDecoder();
 let size=0,text='';
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   size+=value.byteLength;
   if(size>LIMIT)throw fail('FIRECRAWL_SIZE_HOLD');
   text+=decoder.decode(value,{stream:true});
  }
  text+=decoder.decode();
  return JSON.parse(text);
 }catch{throw fail('FIRECRAWL_RESPONSE_HOLD')}
 finally{try{await reader.cancel()}catch{}}
}
export function createPublicResearchReader({authorize,reserve,resolveKey,fetchImpl=globalThis.fetch,now=()=>new Date()}={}){
 if([authorize,reserve,resolveKey,fetchImpl,now].some(x=>typeof x!=='function'))throw fail('PORTS_REQUIRED');
 return async function read({actor,sourceId}={}){
  if(typeof sourceId!=='string'||!Object.hasOwn(SOURCES,sourceId))throw fail('SOURCE_DENIED');
  const url=SOURCES[sourceId];
  if(!actor||await authorize({actor,sourceId,capability:'public.scrape'})!==true)throw fail('ACTOR_DENIED');
  let key;
  try{key=await resolveKey({actor,capability:'public.scrape',provider:'firecrawl'})}catch{throw fail('CREDENTIAL_HOLD')}
  if(typeof key!=='string'||!key.trim()||/[\r\n]/.test(key))throw fail('CREDENTIAL_HOLD');
  // Reservation must be atomic and account-wide across all runtime clients.
  // Never release a reservation after a request whose billing is uncertain.
  if(await reserve({actor,provider:'firecrawl',sourceId,credits:1})!==true)throw fail('QUOTA_HOLD');
  let response;
  try{
   response=await fetchImpl(ENDPOINT,{
    method:'POST',redirect:'error',
    headers:{Authorization:'Bearer '+key,'Content-Type':'application/json',Accept:'application/json'},
    body:JSON.stringify({url,formats:['markdown'],onlyMainContent:true,
     proxy:'basic',parsers:[],skipTlsVerification:false,storeInCache:false,timeout:10000,maxAge:0}),
    signal:AbortSignal.timeout(15000)
   });
  }catch{throw fail('FIRECRAWL_TRANSPORT_HOLD')}
  finally{key=undefined}
  if(!response?.ok||response.status!==200||!/application\/json/i.test(response.headers?.get('content-type')||''))throw fail('FIRECRAWL_HTTP_HOLD');
  const payload=await readBounded(response), data=payload?.data,meta=data?.metadata;
  if(payload?.success!==true||meta?.sourceURL!==url||meta?.url!==url||
   meta?.statusCode!==200||!/^text\/html(?:;|$)/i.test(meta?.contentType||'')||
   typeof data?.markdown!=='string'||!data.markdown.trim())throw fail('EVIDENCE_HOLD');
  return Object.freeze({provider:'firecrawl',sourceId,sourceUrl:url,retrievedAt:now().toISOString(),
   markdown:data.markdown.slice(0,50000),truncated:data.markdown.length>50000,
   evidenceClass:'UNVERIFIED_EXTERNAL_CONTEXT',actionAuthorized:false,readOnly:true});
 };
}
