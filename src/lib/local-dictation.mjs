/**
 * On-device speech only. Never use vendor/cloud recognition fallback,
 * install language packs, or submit a question automatically.
 * @typedef {{isFinal?:boolean,0?:{transcript?:string}}} SpeechResult
 * @typedef {{results?:ArrayLike<SpeechResult>}} SpeechEvent
 * @typedef {{processLocally:boolean,lang:string,continuous:boolean,interimResults:boolean,onresult:((event:SpeechEvent)=>void)|null,onerror:(()=>void)|null,onend:(()=>void)|null,start:()=>void,abort:()=>void}} LocalRecognition
 * @typedef {{new():LocalRecognition,available?:(options:{langs:string[],processLocally:boolean})=>Promise<string>}} LocalRecognitionClass
 * @param {{Recognition?:LocalRecognitionClass,onDraft?:(text:string)=>void,onState?:(state:string)=>void,language?:string}} options
 */
export function createLocalDictation({Recognition,onDraft=()=>{},onState=()=>{},language="en-IN"}={}){
 /** @type {LocalRecognition|null} */
 let active=null;
 let generation=0,checking=false;
 function stop(){
  generation++;checking=false;const previous=active;active=null;
  try{previous?.abort();}catch{}
  onState("idle");
 }
 async function start(){
  if(active||checking)return false;
  if(typeof Recognition!=="function"||typeof Recognition.available!=="function"){onState("unavailable");return false;}
  const token=++generation;checking=true;onState("checking");
  try{
   const status=await Recognition.available({langs:[language],processLocally:true});
   if(token!==generation)return false;
   if(status!=="available"){onState("unavailable");return false;}
   const recognition=new Recognition();
   if(!("processLocally" in recognition)){onState("unavailable");return false;}
   recognition.processLocally=true;recognition.lang=language;recognition.continuous=false;recognition.interimResults=false;
   if(recognition.processLocally!==true){onState("unavailable");return false;}
   recognition.onresult=event=>{
    if(active!==recognition||token!==generation)return;
    const result=Array.from(event.results??[]).find(item=>item.isFinal===true);
    const text=result?.[0]?.transcript?.trim();
    if(text&&text.length<=8000&&!/[\x00-\x1f\x7f]/.test(text))onDraft(text);
   };
   recognition.onerror=()=>{if(active===recognition){active=null;onState("error");}};
   recognition.onend=()=>{if(active===recognition){active=null;onState("idle");}};
   active=recognition;recognition.start();onState("listening");return true;
  }catch{
   if(token===generation){active=null;onState("error");}
   return false;
  }finally{if(token===generation)checking=false;}
 }
 return Object.freeze({start,stop});
}
