// Incremental read-only indexer over pi-subagents async-run artifacts, parent Pi sessions and
// mission records. Per-file offsets make a repeated update read only appended bytes; a file that
// shrank is re-read from its start; a large event file starts at its tail. Nothing is opened outside
// the configured roots, through a symbolic link, or beyond a size bound. Artifact content is
// untrusted: a path read from an artifact is followed only when it resolves inside its root.
// update() returns the contractVersion 2 snapshot; diagnostics keeps its v0.1 shape and index holds
// per-update counters, so an update that reads nothing equals the one before it.
import {lstat,open,realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join,sep} from 'node:path';
import {discoverRoots,dirs,safeId} from './collector.mjs';
import {CONTRACT_VERSION,normalizeRunV2,normalizeEvent,normalizeMission,normalizeSessionHeader,normalizeSessionEntry,normalizeGoal,sessionKey} from './contract.mjs';

export const LIMITS=Object.freeze({statusBytes:1048576,pointerBytes:65536,missionBytes:1048576,headerBytes:65536,eventTailBytes:65536,eventChunkBytes:1048576,eventLineBytes:1048576,sessionChunkBytes:262144,sessionLineBytes:4194304,updateBytes:4194304,maxRuns:250,maxSessions:250,maxMissions:250,maxGoals:200,maxMissing:500,eventRing:80,maxTypes:128,maxModelChanges:20});
const OPEN=constants.O_RDONLY|constants.O_NOFOLLOW;
const counter=()=>Object.create(null);
const bump=(o,k,limit)=>{if(!(k in o)&&Object.keys(o).length>=limit)k='_other';o[k]=(o[k]??0)+1;};
const ring=(list,item,size)=>{list.push(item);if(list.length>size)list.shift();};
const isObject=v=>v&&typeof v==='object'&&!Array.isArray(v);
const time=run=>Date.parse(run.updatedAt??run.startedAt??0);
// Why a path named by an artifact was not used, in the vocabulary of its link family.
const linkReason=(loc,prefix)=>loc.reason==='not-found'?`${prefix}-not-found`:loc.reason==='outside-root'?`${prefix}-outside-root`:`${prefix}-unreadable`;
const missionReason=loc=>loc.reason==='not-found'?'mission-not-found':loc.reason==='outside-root'?'mission-pointer-outside-root':'mission-unreadable';
async function statFile(p){try{const s=await lstat(p);return s.isFile()?{size:s.size,mtimeMs:s.mtimeMs}:null;}catch{return null;}}
async function readWhole(p,max){
 let f;try{f=await open(p,OPEN);const s=await f.stat();if(!s.isFile()||s.size>max)return null;const b=Buffer.alloc(s.size);const {bytesRead}=await f.read(b,0,s.size,0);return b.toString('utf8',0,bytesRead);}catch{return null;}finally{await f?.close();}
}
async function readChunk(p,offset,max){
 let f;try{f=await open(p,OPEN);const s=await f.stat();if(!s.isFile())return null;const start=Math.max(0,Math.min(offset,s.size));const length=Math.max(0,Math.min(max,s.size-start));const b=Buffer.alloc(length);const {bytesRead}=await f.read(b,0,length,start);return {buf:b.subarray(0,bytesRead),size:s.size};}catch{return null;}finally{await f?.close();}
}
// Resolves a path taken from an artifact to a real file inside `root`, or to the reason it is not
// used: the final component must be a regular file and the real path must stay under the real
// root, so a symbolic-link parent cannot lead outside it.
async function locateInside(root,target){
 if(typeof root!=='string'||!root||typeof target!=='string'||!target)return {reason:'outside-root'};
 const lexical=join(target),baseLex=join(root);
 if(!(lexical===baseLex||lexical.startsWith(baseLex.endsWith(sep)?baseLex:baseLex+sep)))return {reason:'outside-root'};
 let st;try{st=await lstat(target);}catch(e){return {reason:e.code==='ENOENT'?'not-found':'unreadable'};}
 if(!st.isFile())return {reason:'unreadable'};
 const [base,real]=await Promise.all([realpath(root).catch(()=>null),realpath(target).catch(()=>null)]);
 if(!base||!real||!(real===base||real.startsWith(base.endsWith(sep)?base:base+sep)))return {reason:'outside-root'};
 return {path:real,stat:{size:st.size,mtimeMs:st.mtimeMs}};
}
async function readHeaderLine(path,max){
 const chunk=await readChunk(path,0,max);
 const end=chunk?chunk.buf.indexOf(10):-1;
 if(end<0)return null;
 try{return JSON.parse(chunk.buf.subarray(0,end).toString('utf8'));}catch{return null;}
}
// Framing for an append-only JSONL file: bytes are consumed exactly once, only complete lines are
// decoded (split on bytes, so UTF-8 is never broken), a trailing partial line waits for its
// newline, and a line longer than `lineBytes` is skipped and counted once. A file larger than
// `tailBytes` at first sight is indexed from its tail and flagged truncated.
function createTail(lineBytes){
 return {offset:0,size:null,dropFirst:false,skipping:false,remainder:Buffer.alloc(0),indexed:0,invalid:0,oversize:0,truncated:false,ring:[],counts:counter(),
  reset(){this.offset=0;this.dropFirst=false;this.skipping=false;this.remainder=Buffer.alloc(0);this.indexed=0;this.invalid=0;this.oversize=0;this.truncated=false;this.ring=[];this.counts=counter();},
  async read(path,size,{tailBytes,chunkBytes},budget,onLine){
   if(this.size===null){this.offset=size>tailBytes?size-tailBytes:0;this.dropFirst=this.offset>0;this.truncated=this.dropFirst;}
   else if(size<this.size){this.reset();this.size=0;}
   this.size=size;
   if(this.offset>=size||budget<=0)return 0;
   // At most one chunk per update: a large file or a backlog is caught up over successive updates.
   const chunk=await readChunk(path,this.offset,Math.min(chunkBytes,budget,size-this.offset));
   if(!chunk)return 0;
   const read=chunk.buf.length;
   this.offset+=read;
   let buf=Buffer.concat([this.remainder,chunk.buf]);
   if(this.skipping){
    // The end of an oversized line: drop everything up to and including its newline.
    const i=buf.indexOf(10);this.remainder=Buffer.alloc(0);buf=i<0?Buffer.alloc(0):buf.subarray(i+1);this.skipping=false;
   }
   const end=buf.lastIndexOf(10);
   this.remainder=end>=0?buf.subarray(end+1):buf;
   const body=end>=0?buf.subarray(0,end):Buffer.alloc(0);
   if(this.remainder.length>lineBytes){this.skipping=true;if(!this.dropFirst)this.oversize++;this.dropFirst=false;this.remainder=Buffer.alloc(0);}
   let start=0;
   while(start<body.length){
    const nl=body.indexOf(10,start),line=body.subarray(start,nl<0?body.length:nl);start=line.length+start+1;
    if(this.dropFirst){this.dropFirst=false;continue;}
    if(line.length>lineBytes){this.oversize++;continue;}
    onLine(line.toString('utf8'));
   }
   return read;
  }};
}
const parseLine=line=>{try{return JSON.parse(line);}catch{return undefined;}};

export function createIndexer({roots=null,sessionsRoot=null,missionsRoot=null,summaries=false,sessionScan=false,limits={},now=Date.now}={}){
 const L={...LIMITS,...limits};
 const runs=new Map(),missions=new Map(),sessions=new Map(),childHeaders=new Map();
 // Run id -> last observed state and time, for the missing list of the next update.
 let lastSeen=new Map();
 const index={statusReads:0,pointerReads:0,headerReads:0,recordReads:0,eventBytesRead:0,sessionBytesRead:0,truncations:0,limited:false,limits:L};

 async function readRun(dir,name,st){
  let s=runs.get(dir);
  if(s&&s.statusSize===st.size&&s.statusMtime===st.mtimeMs)return s;
  const raw=parseLine(await readWhole(join(dir,'status.json'),L.statusBytes));
  index.statusReads++;
  const run=isObject(raw)?normalizeRunV2(raw,name,{summaries}):null;
  if(!run){runs.delete(dir);return null;}
  const step=Array.isArray(raw.steps)?raw.steps[0]:null;
  s=Object.assign(s??{events:createTail(L.eventLineBytes),pointer:null,pointerStat:null},{dir,run,statusSize:st.size,statusMtime:st.mtimeMs,sessionPath:typeof raw.sessionId==='string'?raw.sessionId:undefined,childSessionPath:typeof step?.sessionFile==='string'?step.sessionFile:undefined});
  runs.set(dir,s);
  return s;
 }
 async function readPointer(s){
  const stat=await statFile(join(s.dir,'mission.json'));
  if(!stat){s.pointer=null;s.pointerStat=null;return;}
  if(s.pointerStat&&s.pointerStat.size===stat.size&&s.pointerStat.mtimeMs===stat.mtimeMs&&s.pointer)return;
  const p=parseLine(await readWhole(join(s.dir,'mission.json'),L.pointerBytes));index.pointerReads++;
  s.pointerStat=stat;
  s.pointer=isObject(p)&&safeId(p.missionId)?{missionId:safeId(p.missionId),missionDir:typeof p.missionDir==='string'?p.missionDir:null}:null;
 }
 async function readEvents(s,budget){
  const stat=await statFile(join(s.dir,'events.jsonl')),t=s.events;
  if(!stat){t.reset();t.size=null;Object.assign(s.run,{events:[],eventCounts:{},eventsIndexed:0,invalidEvents:0,oversizeEvents:0,eventsTruncated:false});return 0;}
  if(t.size!==null&&stat.size<t.size){t.reset();index.truncations++;}
  const read=await t.read(join(s.dir,'events.jsonl'),stat.size,{tailBytes:L.eventTailBytes,chunkBytes:L.eventChunkBytes},Math.max(0,budget),line=>{
   if(!line.trim())return;
   const meta=normalizeEvent(parseLine(line));
   if(!meta){t.invalid++;return;}
   t.indexed++;bump(t.counts,meta.type,L.maxTypes);ring(t.ring,meta,L.eventRing);
  });
  index.eventBytesRead+=read;
  if(t.offset<stat.size)index.limited=true;
  Object.assign(s.run,{events:[...t.ring],eventCounts:{...t.counts},eventsIndexed:t.indexed,invalidEvents:t.invalid,oversizeEvents:t.oversize,eventsTruncated:t.truncated});
  return read;
 }
 async function readMission(s){
  const r=s.run,pointer=s.pointer;
  if(!pointer){r.missionId=null;r.reasons.mission='no-mission-pointer';return null;}
  let m=missions.get(pointer.missionId);
  if(!m){m={id:pointer.missionId,stat:null,record:undefined,normalized:null,reason:null,liveRunIds:[]};missions.set(m.id,m);}
  r.missionId=m.id;
  const target=pointer.missionDir?join(pointer.missionDir,m.id+'.json'):null;
  const loc=await locateInside(missionsRoot,target);
  if(loc.path===undefined){m.reason=missionReason(loc);m.stat=null;m.normalized=null;}
  else if(!m.stat||m.stat.size!==loc.stat.size||m.stat.mtimeMs!==loc.stat.mtimeMs){
   m.stat=loc.stat;m.reason=null;
   const text=await readWhole(loc.path,L.missionBytes);index.recordReads++;
   if(text===null){m.record=null;m.normalized=null;m.reason='mission-unreadable';}
   else{m.record=parseLine(text);m.normalized=normalizeMission(m.record,m.id,{summaries});if(!m.normalized)m.reason='mission-invalid';}
  }
  r.reasons.mission=m.reason;
  return m.reason?null:m;
 }
 async function readChildHeader(path){
  const stat=await statFile(path),cached=childHeaders.get(path);
  if(stat&&cached&&cached.size===stat.size&&cached.mtimeMs===stat.mtimeMs)return cached.value;
  const loc=await locateInside(sessionsRoot,path);
  let value;
  if(loc.path===undefined)value={reason:linkReason(loc,'child-session'),parentId:null};
  else{
   const h=await readHeaderLine(loc.path,L.headerBytes);index.headerReads++;
   const ok=isObject(h)&&h.type==='session',parentId=ok?sessionKey(h.parentSession):null;
   value={reason:ok?(parentId?null:'parent-session-not-uuid-form'):'child-header-invalid',parentId};
  }
  if(stat&&loc.path!==undefined)childHeaders.set(path,{size:stat.size,mtimeMs:stat.mtimeMs,value});
  return value;
 }
 async function readSession(key,list,budget){
  let s=sessions.get(key);
  if(!s){s={key,stat:null,header:null,headerSize:null,reason:null,tail:createTail(L.sessionLineBytes),entries:counter(),customTypes:counter(),roles:counter(),goals:new Map(),modelChanges:[],thinkingLevel:null,lastEntryAt:null,invalid:0};sessions.set(key,s);}
  const loc=await locateInside(sessionsRoot,list[0].sessionPath);
  if(loc.path===undefined){s.reason=linkReason(loc,'session');s.stat=null;s.header=null;s.headerSize=null;s.tail.reset();s.entries=counter();s.customTypes=counter();s.roles=counter();s.goals=new Map();s.modelChanges=[];s.thinkingLevel=null;s.lastEntryAt=null;s.invalid=0;}
  else{
   s.stat=loc.stat;
   if(!s.header||s.headerSize===null||loc.stat.size<s.headerSize){
    s.headerSize=loc.stat.size;
    const h=await readHeaderLine(loc.path,L.headerBytes);index.headerReads++;
    s.header=normalizeSessionHeader(h);
    s.reason=s.header?null:'session-unreadable';
   }else s.reason=s.header?null:'session-unreadable';
   if(sessionScan&&s.header){
    if(s.tail.size!==null&&loc.stat.size<s.tail.size){s.tail.reset();s.entries=counter();s.customTypes=counter();s.roles=counter();s.goals=new Map();s.modelChanges=[];s.thinkingLevel=null;s.lastEntryAt=null;s.invalid=0;index.truncations++;}
    const read=await s.tail.read(loc.path,loc.stat.size,{tailBytes:Number.MAX_SAFE_INTEGER,chunkBytes:L.sessionChunkBytes},Math.max(0,budget),line=>{
     if(!line.trim())return;
     const meta=normalizeSessionEntry(parseLine(line));
     if(!meta){s.invalid++;return;}
     bump(s.entries,meta.type,64);
     if(meta.role)bump(s.roles,meta.role,16);
     if(meta.customType)bump(s.customTypes,meta.customType,64);
     if(meta.model)ring(s.modelChanges,{at:meta.at,model:meta.model},L.maxModelChanges);
     if(meta.thinkingLevel)s.thinkingLevel=meta.thinkingLevel;
     if(meta.at)s.lastEntryAt=meta.at;
     if(meta.goal&&safeId(meta.goal.goalId))s.goals.set(meta.goal.goalId,meta.goal);
    });
    index.sessionBytesRead+=read;
    if(s.tail.offset<loc.stat.size)index.limited=true;
   }
  }
  // A session-level failure explains the absence; otherwise a child-header mismatch is kept.
  for(const item of list)item.run.reasons.session=s.reason??(item.linkMismatch?'session-link-mismatch':null);
  const accessible=!!(s.header&&s.stat),scanned=sessionScan&&accessible;
  return {id:key,startedAt:s.header?.startedAt??null,project:s.header?.project??null,parentSessionId:s.header?.parentSessionId??null,accessible,
   runIds:list.map(i=>i.run.id).sort(),runCount:list.length,firstRunAt:list.map(i=>i.run.startedAt).filter(Boolean).sort()[0]??null,lastRunAt:list.map(i=>i.run.updatedAt).filter(Boolean).sort().at(-1)??null,
   entryCounts:scanned?{...s.entries}:null,customTypeCounts:scanned?{...s.customTypes}:null,messageRoles:scanned?{...s.roles}:null,modelChanges:scanned?s.modelChanges.map(m=>({...m})):null,thinkingLevel:scanned?s.thinkingLevel:null,lastEntryAt:scanned?s.lastEntryAt:null,goalIds:scanned?[...s.goals.keys()].sort():null,
   scan:{enabled:sessionScan,bytesRead:scanned?s.tail.offset:0,bytesTotal:s.stat?.size??null,complete:scanned?s.tail.offset>=s.stat.size:null,skippedLines:scanned?s.tail.oversize:0,invalidLines:scanned?s.invalid:0}};
 }

 async function update(){
  Object.assign(index,{statusReads:0,pointerReads:0,headerReads:0,recordReads:0,eventBytesRead:0,sessionBytesRead:0,truncations:0,limited:false});
  let budget=L.updateBytes;
  const useRoots=roots??await discoverRoots();
  const candidates=new Map(),visitedDirs=new Set();
  let scanned=0,unreadable=0,statusless=0,visited=0;
  for(const root of useRoots){
   for(const name of await dirs(root)){
    if(++scanned>5000)break;
    const dir=join(root,name),statusPath=join(dir,'status.json');
    let st;try{st=await lstat(statusPath);}catch(e){if(e.code==='ENOENT')statusless++;else unreadable++;continue;}
    if(!st.isFile()||st.size>L.statusBytes){unreadable++;continue;}
    const s=await readRun(dir,name,st);
    if(!s){unreadable++;continue;}
    visited++;visitedDirs.add(dir);
    // The same run id in two directories (two roots, a replayed directory) is one run: the first
    // seen wins unless the other has a strictly newer update, as in v0.1.
    const other=candidates.get(s.run.id);
    if(!other||time(s.run)>time(other.run))candidates.set(s.run.id,s);
   }
   if(scanned>5000)break;
  }
  // Events share one byte budget per update across all runs; a run that gets no budget this
  // time (or a duplicate directory that lost) is caught up on a later update.
  const ordered=[...candidates.values()].sort((a,b)=>time(b.run)-time(a.run));
  for(const s of ordered){await readPointer(s);budget-=await readEvents(s,budget);}
  const winners=[...candidates.values()].sort((a,b)=>time(b.run)-time(a.run));
  const shown=winners.slice(0,L.maxRuns);
  const collectedAt=new Date(now()).toISOString(),live=new Set(shown.map(s=>s.run.id));
  const capped=scanned>5000||winners.length>L.maxRuns;
  index.limited=index.limited||capped;
  for(const s of shown){
   const r=s.run;
   r.stale=r.state==='running'&&!!r.updatedAt&&now()-Date.parse(r.updatedAt)>120000;
   // Recomputed every update: a parent or child that expired since the last update is reported.
   if(r.parentRunId){r.parentPresent=live.has(r.parentRunId);r.reasons.parent=r.parentPresent?null:'parent-not-in-live-set';}
   for(const c of r.children)c.present=live.has(c.runId);
   if(!r.sessionId)r.reasons.session=typeof s.sessionPath==='string'?'session-id-not-uuid-form':'no-session-id';
   // The child session header records the launching session; it is read only under the sessions
   // root and must name the same session as status.json, or the mismatch is reported.
   s.linkMismatch=false;
   if(s.childSessionPath){
    const child=await readChildHeader(s.childSessionPath);
    r.childSessionParentId=child.parentId;r.reasons.childSession=child.reason;
    if(child.parentId&&r.sessionId&&child.parentId!==r.sessionId)s.linkMismatch=true;
   }else{r.childSessionParentId=null;r.reasons.childSession='no-child-session-file';}
  }
  // Missions: only records pointed at by live runs inside the scanned roots.
  const missionList=[];
  for(const s of shown){const m=await readMission(s);if(m&&!missionList.includes(m)){m.liveRunIds=[];missionList.push(m);}if(m)m.liveRunIds.push(s.run.id);}
  for(const id of missions.keys())if(!missionList.some(m=>m.id===id))missions.delete(id);
  // Sessions: live runs grouped by sanitized session key. Only the header is read unless the
  // session scan is opted in; the parent session file is opened only under the sessions root.
  const groups=new Map();
  for(const s of shown){const key=s.run.sessionId;if(key){const list=groups.get(key)??[];list.push(s);groups.set(key,list);}}
  for(const key of sessions.keys())if(!groups.has(key))sessions.delete(key);
  const sessionList=[],goals=[];
  for(const [key,list] of groups){
   const before=index.sessionBytesRead;
   const session=await readSession(key,list,budget);
   budget-=index.sessionBytesRead-before;
   sessionList.push(session);
   if(sessionScan&&session.accessible)for(const data of sessions.get(key).goals.values()){const goal=normalizeGoal(data,{summaries});if(goal)goals.push({sessionId:key,...goal});}
  }
  sessionList.sort((a,b)=>(b.lastRunAt??'').localeCompare(a.lastRunAt??''));
  goals.sort((a,b)=>(b.timeStartedAt??'').localeCompare(a.timeStartedAt??''));
  const missing=[];
  for(const [id,seen] of lastSeen)if(!candidates.has(id))missing.push({id,state:seen.state,lastSeenAt:seen.at});
  missing.sort((a,b)=>(b.lastSeenAt??'').localeCompare(a.lastSeenAt??''));
  lastSeen=new Map([...candidates.values()].map(s=>[s.run.id,{state:s.run.state,at:collectedAt}]));
  for(const dir of runs.keys())if(!visitedDirs.has(dir))runs.delete(dir);
  // Snapshots are detached from the live state: a later update never mutates a returned one.
  return {mode:'local',contractVersion:CONTRACT_VERSION,collectedAt,runs:shown.map(s=>structuredClone(s.run)),sessions:sessionList.slice(0,L.maxSessions),
   missions:missionList.slice(0,L.maxMissions).map(m=>({...structuredClone(m.normalized),record:'present',liveRunIds:[...new Set(m.liveRunIds)].sort()})),goals:goals.slice(0,L.maxGoals),
   diagnostics:{roots:useRoots.length,scanned,unreadable,statusless,limited:capped},
   index:{...index,limits:L,runsLive:shown.length,runsDuplicated:visited-candidates.size,missing:missing.slice(0,L.maxMissing),missingCount:missing.length,missionRecords:missionList.length,sessionScan,summaries,sessionsRootConfigured:!!sessionsRoot,missionsRootConfigured:!!missionsRoot},
   quota:null};
 }
 return {update};
}
