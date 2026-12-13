// Durable local history of observed runs (contractVersion 2). An append-only JSONL file under the
// data directory holds one record per observed change: only the fixed HISTORY_FIELDS, never an
// event, a path or any text. Retention is by the age of a run's newest sample and by record count;
// it is applied with an atomic rewrite when the file is opened, at least every sweep interval
// while recording, and whenever the record cap is passed. A missing artifact is recorded as such;
// no state is ever invented.
import {mkdir,open,readFile,rename,stat,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {CONTRACT_VERSION} from './contract.mjs';

export const HISTORY_VERSION=1;
export const HISTORY_DEFAULTS=Object.freeze({days:30,maxRecords:20000,sweepEveryMs:3600000,file:'history.jsonl',maxBytes:67108864});
// Key order of every record. Nothing outside this list is ever written, also not with summaries on.
export const HISTORY_FIELDS=Object.freeze(['v','at','runId','artifact','agent','project','startedAt','state','stale','tokens','toolCount','turnCount','durationMs','endedAt','model','thinking','stepCount','acceptance','parentRunId','workflowKey','sessionId','missionId']);
// A sample is appended when one of these differs from the run's previous sample. Token, tool,
// turn and duration fields are carried along but never trigger a sample, so a long run does not
// grow the file while it only makes progress.
export const HISTORY_TRIGGERS=Object.freeze(['state','stale','model','thinking','endedAt','stepCount','acceptance','parentRunId','workflowKey','sessionId','missionId','artifact']);
const DAY=86400000;
const iso=ms=>new Date(ms).toISOString();
const recordOf=(run,at,artifact)=>({v:HISTORY_VERSION,at:iso(at),runId:run.id,artifact,agent:run.agent??null,project:run.project??null,startedAt:run.startedAt??null,state:run.state??'unknown',stale:!!run.stale,tokens:run.tokens??null,toolCount:run.toolCount??null,turnCount:run.turnCount??null,durationMs:run.durationMs??null,endedAt:run.endedAt??null,model:run.model??null,thinking:run.thinking??null,stepCount:run.stepCount??null,acceptance:run.acceptance?.status??null,parentRunId:run.parentRunId??null,workflowKey:run.workflowKey??null,sessionId:run.sessionId??null,missionId:run.missionId??null});

export function createHistory({dir,days=HISTORY_DEFAULTS.days,maxRecords=HISTORY_DEFAULTS.maxRecords,sweepEveryMs=HISTORY_DEFAULTS.sweepEveryMs,now=Date.now}={}){
 if(typeof dir!=='string'||!dir)throw Error('history directory required');
 if(!Number.isInteger(days)||days<1||days>3650)throw Error('Invalid history retention days');
 if(!Number.isInteger(maxRecords)||maxRecords<100||maxRecords>1000000)throw Error('Invalid history max records');
 if(!Number.isInteger(sweepEveryMs)||sweepEveryMs<0)throw Error('Invalid history sweep interval');
 const file=join(dir,HISTORY_DEFAULTS.file);
 const records=[],last=new Map(),runs=new Map();
 let pending=[],corrupt=0,torn=0,lastSweep=0;
 const line=r=>JSON.stringify(r)+'\n';
 function index(r){
  records.push(r);last.set(r.runId,r);
  let x=runs.get(r.runId);
  if(!x){x={id:r.runId,firstSeenAt:r.at,lastSeenAt:r.at,lastState:r.state,sampleCount:0,artifact:r.artifact,transitions:[]};runs.set(r.runId,x);}
  x.lastSeenAt=r.at;x.lastState=r.state;x.sampleCount++;x.artifact=r.artifact;
  if(x.transitions.at(-1)?.state!==r.state)x.transitions.push({at:r.at,state:r.state});
 }
 async function rewrite(kept){
  await mkdir(dir,{recursive:true,mode:0o700});
  const tmp=file+'.tmp',f=await open(tmp,'w',0o600);
  try{await f.writeFile(kept.map(line).join(''));await f.sync();}finally{await f.close();}
  await rename(tmp,file);
 }
 // Retention: samples of runs last seen inside the window, then the newest maxRecords samples.
 async function retain(){
  const cutoff=iso(now()-days*DAY);
  const newest=new Map();for(const r of records)if(!newest.has(r.runId)||r.at>newest.get(r.runId))newest.set(r.runId,r.at);
  const kept=records.filter(r=>newest.get(r.runId)>=cutoff).slice(-maxRecords);
  const removed=records.length-kept.length;
  if(removed>0){await rewrite(kept);records.length=0;last.clear();runs.clear();for(const r of kept)index(r);}else await flush();
  pending=[];
  return {kept:kept.length,removed};
 }
 async function flush(){
  if(!pending.length)return;
  await mkdir(dir,{recursive:true,mode:0o700});
  const f=await open(file,'a',0o600);
  try{await f.writeFile(pending.map(line).join(''));await f.sync();}finally{await f.close();}
  pending=[];
 }
 return {
  get count(){return records.length;},
  get file(){return file;},
  // Loads the file, heals a torn trailing line and applies retention before the first sample.
  async open(){
   // Created eagerly so an unusable location fails here, before the first sample.
   await mkdir(dir,{recursive:true,mode:0o700});
   let text='';
   try{
    const s=await stat(file);
    if(s.size>HISTORY_DEFAULTS.maxBytes){
     const f=await open(file,'r');try{const b=Buffer.alloc(HISTORY_DEFAULTS.maxBytes);const {bytesRead}=await f.read(b,0,b.length,s.size-b.length);text=b.toString('utf8',0,bytesRead);text=text.slice(text.indexOf('\n')+1);torn++;}finally{await f.close();}
    }else text=await readFile(file,'utf8');
   }catch(e){if(e.code!=='ENOENT')throw e;}
   const end=text.lastIndexOf('\n');
   if(end<0){if(text)torn++;text='';}else if(end!==text.length-1){torn++;text=text.slice(0,end+1);}
   for(const l of text.split('\n')){
    if(!l)continue;
    let r;try{r=JSON.parse(l);}catch{corrupt++;continue;}
    if(!r||typeof r!=='object'||typeof r.runId!=='string'||typeof r.at!=='string'){corrupt++;continue;}
    index(r);
   }
   // Retention always runs on open, so expired samples go even when nothing else triggers it.
   if(torn)await rewrite(records);
   lastSweep=now();
   await retain();
   return {loaded:records.length,corrupt,torn};
  },
  // Appends one sample per run whose trigger fields changed and one per run whose artifact
  // vanished; persists, and applies retention when the sweep interval has elapsed or the record
  // cap is passed.
  async record({runs:live=[],missing=[]}={}){
   const at=now();let added=0;
   for(const run of live){
    if(!run||typeof run.id!=='string')continue;
    const s=recordOf(run,at,'present'),prev=last.get(run.id);
    if(!prev||HISTORY_TRIGGERS.some(k=>prev[k]!==s[k])){pending.push(s);index(s);added++;}
   }
   for(const m of missing){
    const id=typeof m==='string'?m:m?.id,prev=last.get(id);
    if(prev&&prev.artifact!=='missing'){const s={...prev,at:iso(at),artifact:'missing'};pending.push(s);index(s);added++;}
   }
   // The age window is checked on every record at most once per sweep interval; the cap always.
   if(records.length>maxRecords||now()-lastSweep>=sweepEveryMs){await retain();lastSweep=now();}else await flush();
   return added;
  },
  retain,
  summary(){let missing=0;for(const x of runs.values())if(x.artifact==='missing')missing++;return {enabled:true,recordCount:records.length,runCount:runs.size,missingRunCount:missing,retained:{days,maxRecords}};},
  report({limit=250}={}){
   const list=[...runs.values()].map(x=>({...x,transitions:x.transitions.slice(-20)})).sort((a,b)=>b.lastSeenAt.localeCompare(a.lastSeenAt)).slice(0,limit);
   return {mode:'local',contractVersion:CONTRACT_VERSION,generatedAt:iso(now()),enabled:true,retention:{days,maxRecords},recordCount:records.length,runCount:runs.size,missingRunCount:[...runs.values()].filter(x=>x.artifact==='missing').length,runs:list};
  },
  async close(){await flush();await unlink(file+'.tmp').catch(()=>{});}
 };
}
