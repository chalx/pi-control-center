import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink,utimes,cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {createIndexer,LIMITS} from '../dist/server/indexer.js';
import {scan} from '../dist/server/collector.js';

// PCC-002: incremental indexing, explicit correlation, bounded reads and opt-in text over
// contractVersion 2. Run fixtures are generated in temporary directories because test/fixtures/v3
// is pinned by test/contract.test.mjs; session and mission shapes come from the sanitized static
// fixtures. Every value is synthetic; PRIVATE-* markers must never reach a snapshot unopted.
const T0=1760000000000,iso=ms=>new Date(ms).toISOString();
const fixtures=fileURLToPath(new URL('./fixtures/',import.meta.url));
const U1='00000000-0000-4000-8000-000000000001',U3='00000000-0000-4000-8000-000000000003',U9='00000000-0000-4000-8000-000000000009';
const SESSION_FILE='1760000000000_'+U1+'.jsonl';
const PRIVATE=['PRIVATE-','/sessions/','/workspace/','/runs/','/Users/','~/fx','@example'];
const assertNoPrivate=(snapshot,markers=PRIVATE)=>{const text=JSON.stringify(snapshot);for(const m of markers)assert.ok(!text.includes(m),`snapshot must not contain ${m}`);};
const byId=(snapshot,id)=>{const r=snapshot.runs.find(x=>x.id===id);assert.ok(r,`run ${id} present`);return r;};
const event=(type,extra={})=>JSON.stringify({type,ts:T0,...extra})+'\n';
async function tmp(){return mkdtemp(join(tmpdir(),'pcc-index-'));}
// sessionFile null omits steps[0].sessionFile; status.steps replaces the single default step.
async function writeRun(root,id,{status={},events=null,pointer=null,sessionFile='/sessions/example/child-'+id+'.jsonl'}={}){
 const dir=join(root,id);await mkdir(dir,{recursive:true});
 const steps=(status.steps??[{}]).map(s=>({agent:'data',status:'complete',description:'PRIVATE-TASK review ~/fx/repo and mail fx@example.com',label:'data',...(sessionFile===null?{}:{sessionFile}),...s}));
 if(status.steps)for(const step of steps)if(!('sessionFile'in step))step.sessionFile='/sessions/example/child-'+id+'.jsonl';
 await writeFile(join(dir,'status.json'),JSON.stringify({lifecycleArtifactVersion:3,runId:id,toolCallId:'toolu_'+id,sessionId:'/sessions/example/parent-session.jsonl',mode:'single',state:'complete',startedAt:T0,lastUpdate:T0+9000,pid:1,bootId:'boot-fx',cwd:'/workspace/Example-Project',currentStep:0,chainStepCount:1,steps,totalTokens:{input:100,output:20,total:120,window:120,windowPeak:120},turnCount:1,toolCount:1,endedAt:T0+9000,totalCost:{costUsd:0.001,inputTokens:100,outputTokens:20},processTerminal:{version:1,state:'observed',runId:id,observedAt:T0+9000,instances:[{kind:'runner',exitCode:0}]},...status,steps:status.steps??steps}));
 if(events!==null)await writeFile(join(dir,'events.jsonl'),typeof events==='string'?events:events.map(l=>typeof l==='string'?l:JSON.stringify(l)).join('\n')+(events.length?'\n':''));
 if(pointer)await writeFile(join(dir,'mission.json'),JSON.stringify({schemaVersion:1,missionId:pointer.id,projectRoot:'/workspace/Example-Project',missionDir:pointer.dir,globalIndexDir:'/missions/index',writeGlobalIndex:true,autoCreated:true}));
 return dir;
}
async function roots(n=1){const base=await tmp();const list=[];for(let i=0;i<n;i++){const root=join(base,'pi-subagents-fx'+(i?i:''),'async-subagent-runs');await mkdir(root,{recursive:true});list.push(root);}return {base,list};}
// A home directory holding the sessions and missions roots plus copies of the static fixtures.
async function home(){
 const base=await tmp(),sessionsRoot=join(base,'sessions'),missionsRoot=join(base,'missions');
 await mkdir(join(sessionsRoot,'x'),{recursive:true});await mkdir(join(sessionsRoot,'children'),{recursive:true});await mkdir(join(missionsRoot,'projects','fx-project'),{recursive:true});
 await cp(join(fixtures,'sessions',SESSION_FILE),join(sessionsRoot,'x',SESSION_FILE));
 await cp(join(fixtures,'sessions','children'),join(sessionsRoot,'children'),{recursive:true});
 await cp(join(fixtures,'missions','projects','fx-project','mission-fx-1.json'),join(missionsRoot,'projects','fx-project','mission-fx-1.json'));
 return {base,sessionsRoot,missionsRoot,parentFile:join(sessionsRoot,'x',SESSION_FILE),childFile:join(sessionsRoot,'children','fx-child-a','session.jsonl'),missionDir:join(missionsRoot,'projects','fx-project')};
}

test('update() is idempotent and replays: no change means no read and an identical snapshot',async()=>{
 const {list:[root]}=await roots();
 try{
  await writeRun(root,'fx-a',{events:[event('subagent.run.started'),event('tool_execution_start',{toolName:'read'})]});
  await writeRun(root,'fx-b',{events:[event('subagent.run.started')]});
  const ix=createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:null,missionsRoot:null});
  const first=await ix.update(),second=await ix.update();
  assert.equal(first.contractVersion,2);assert.equal(first.mode,'local');assert.equal(first.quota,null);
  assert.equal(first.index.statusReads,2);assert.ok(first.index.eventBytesRead>0);
  assert.deepEqual({statusReads:second.index.statusReads,eventBytesRead:second.index.eventBytesRead,sessionBytesRead:second.index.sessionBytesRead,truncations:second.index.truncations},{statusReads:0,eventBytesRead:0,sessionBytesRead:0,truncations:0});
  assert.deepEqual({...second,index:null},{...first,index:null});
  const replay=await createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:null,missionsRoot:null}).update();
  assert.deepEqual({...replay,index:null},{...second,index:null});
  assert.deepEqual(replay.index.limits,{...LIMITS});
  assert.deepEqual(Object.keys(second.diagnostics),['roots','scanned','unreadable','statusless','limited','discovery','truncatedListings']);
  assert.deepEqual([second.runs.map(r=>r.id),second.runs.map(r=>r.events.length)],[['fx-a','fx-b'],[2,1]]);
  assert.deepEqual([second.runs[0].events[1].tool,second.runs[0].eventCounts,second.runs[0].eventsTruncated],['read',{'subagent.run.started':1,tool_execution_start:1},false]);
  assertNoPrivate(second);
 }finally{await rm(join(root,'..','..'),{recursive:true,force:true});}
});

test('status.json is re-read only when its size or mtime changes',async()=>{
 const {list:[root],base}=await roots();
 try{
  const dir=await writeRun(root,'fx-a');
  await utimes(join(dir,'status.json'),T0/1000,T0/1000);
  const ix=createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:null,missionsRoot:null});
  assert.equal((await ix.update()).index.statusReads,1);
  const text=await readFile(join(dir,'status.json'),'utf8');
  await writeFile(join(dir,'status.json'),text.replace('"toolCount":1','"toolCount":2'));
  await utimes(join(dir,'status.json'),T0/1000,T0/1000);
  const sameSize=await ix.update();
  assert.deepEqual([sameSize.index.statusReads,byId(sameSize,'fx-a').toolCount],[0,1]);
  await writeFile(join(dir,'status.json'),text.replace('"toolCount":1','"toolCount":12'));
  const changed=await ix.update();
  assert.deepEqual([changed.index.statusReads,byId(changed,'fx-a').toolCount],[1,12]);
 }finally{await rm(base,{recursive:true,force:true});}
});

test('events.jsonl is read incrementally: appends advance the offset and a partial last line waits',async()=>{
 const {list:[root],base}=await roots();
 try{
  const l1=event('subagent.run.started'),l2=event('tool_execution_start',{toolName:'read'}),l3=event('tool_execution_end',{toolName:'read'}),l4=event('subagent.run.completed',{status:'complete'});
  const dir=await writeRun(root,'fx-a',{events:l1+l2+l3.slice(0,-1)});
  const ix=createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:null,missionsRoot:null});
  const first=await ix.update();
  assert.equal(byId(first,'fx-a').eventsIndexed,2);assert.equal(first.index.limited,false);
  await writeFile(join(dir,'events.jsonl'),l1+l2+l3+l4);
  const second=await ix.update();
  assert.equal(byId(second,'fx-a').eventsIndexed,4);
  assert.equal(second.index.eventBytesRead,('\n'+l4).length);
  assert.deepEqual(byId(second,'fx-a').eventCounts,{'subagent.run.started':1,tool_execution_start:1,tool_execution_end:1,'subagent.run.completed':1});
  assert.equal(byId(second,'fx-a').events.at(-1).state,'completed');
 }finally{await rm(base,{recursive:true,force:true});}
});

test('events.jsonl truncation resets the index and recounts without stale counts',async()=>{
 const {list:[root],base}=await roots();
 try{
  const dir=await writeRun(root,'fx-a',{events:[event('subagent.run.started'),event('tool_execution_start',{toolName:'read'}),event('tool_execution_end',{toolName:'read'})]});
  const ix=createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:null,missionsRoot:null});
  const first=await ix.update();assert.equal(byId(first,'fx-a').eventsIndexed,3);
  await writeFile(join(dir,'events.jsonl'),event('subagent.run.started')+event('subagent.run.stopped'));
  const second=await ix.update();
  assert.equal(second.index.truncations,1);
  assert.deepEqual(byId(second,'fx-a').eventCounts,{'subagent.run.started':1,'subagent.run.stopped':1});
  assert.equal(byId(second,'fx-a').eventsIndexed,2);assert.equal(byId(second,'fx-a').events.at(-1).type,'subagent.run.stopped');
 }finally{await rm(base,{recursive:true,force:true});}
});

test('invalid, mis-shaped, oversized and duplicate event lines are counted, skipped and expose no payload',async()=>{
 const {list:[root],base}=await roots();
 try{
  const good=JSON.stringify({type:'tool_execution_start',toolName:'bash',args:{cmd:'PRIVATE-ARGS'},ts:T0});
  await writeRun(root,'fx-invalid',{events:[good,'{bad','[1,2]','{"type":123}','',good,good].join('\n')+'\n'});
  await writeRun(root,'fx-oversize',{events:[JSON.stringify({type:'tool_execution_end',toolName:'read',result:{text:'PRIVATE-RESULT '.repeat(20)},ts:T0})+'\n']});
  const snapshot=await createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:null,missionsRoot:null,limits:{eventLineBytes:200}}).update();
  const r=byId(snapshot,'fx-invalid');
  assert.deepEqual([r.eventsIndexed,r.invalidEvents,r.oversizeEvents,r.eventCounts],[3,3,0,{tool_execution_start:3}]);
  const o=byId(snapshot,'fx-oversize');
  assert.deepEqual([o.eventsIndexed,o.invalidEvents,o.oversizeEvents],[0,0,1]);
  assertNoPrivate(snapshot);
 }finally{await rm(base,{recursive:true,force:true});}
});

test('nested runs correlate only through parentWorkflowRunId and workflowChildren; a missing parent or child is reported, never inferred',async()=>{
 const {list:[root],base}=await roots();
 try{
  const step=(agent)=>({agent});
  await writeRun(root,'fx-root',{status:{mode:'workflow',steps:[step('planner'),step('domain'),step('data')],workflowChildren:{version:1,workflowRunId:'fx-root',workflowState:'complete',parentToolCallId:'toolu_root',inventoryComplete:true,children:[{agent:'domain',childId:'c1',runId:'fx-child-a',sessionFile:'/sessions/example/c1/session.jsonl',sessionName:'c1',state:'complete'},{agent:'domain',childId:'c2',runId:'fx-child-b',sessionName:'c2',state:'complete'},{agent:'qa',childId:'c3',runId:'fx-child-gone',state:'stopped'}]},workflow:{trace:[{agent:'domain',key:'a',label:'A',operation:'run',state:'completed'}],resource:{kind:'workflow'},value:{ok:true}}}});
  await writeRun(root,'fx-child-a',{status:{parentWorkflowRunId:'fx-root',workflowKey:'plan'}});
  await writeRun(root,'fx-child-b',{status:{parentWorkflowRunId:'fx-root',workflowKey:'act',lastUpdate:T0+10000}});
  await writeRun(root,'fx-orphan',{status:{parentWorkflowRunId:'fx-parent-expired',workflowKey:'x'}});
  const snapshot=await createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:null,missionsRoot:null}).update();
  const rootRun=byId(snapshot,'fx-root');
  assert.equal(rootRun.stepCount,3);assert.deepEqual(rootRun.children.map(c=>[c.runId,c.present,c.state]),[['fx-child-a',true,'completed'],['fx-child-b',true,'completed'],['fx-child-gone',false,'stopped']]);
  assert.equal(rootRun.parentRunId,null);assert.equal(rootRun.reasons.parent,'no-parent-recorded');assert.equal(rootRun.parentPresent,null);
  const a=byId(snapshot,'fx-child-a'),b=byId(snapshot,'fx-child-b'),orphan=byId(snapshot,'fx-orphan');
  assert.deepEqual([a.parentRunId,a.workflowKey,a.parentPresent,a.reasons.parent],['fx-root','plan',true,null]);
  assert.deepEqual([b.parentRunId,b.workflowKey],['fx-root','act']);
  assert.deepEqual([orphan.parentRunId,orphan.parentPresent,orphan.reasons.parent],['fx-parent-expired',false,'parent-not-in-live-set']);
  assert.ok(snapshot.runs.every(r=>r.graph===null),'no graph is inferred');
  assert.deepEqual([snapshot.sessions,snapshot.missions,snapshot.goals],[[],[],[]]);
 }finally{await rm(base,{recursive:true,force:true});}
});

test('duplicate run ids across two roots keep the first seen unless the other is strictly newer, and re-bind when it changes',async()=>{
 const {list:[rootA,rootB],base}=await roots(2);
 try{
  await writeRun(rootA,'fx-dup',{status:{turnCount:1}});
  await writeRun(rootB,'fx-dup',{status:{turnCount:2,lastUpdate:T0+5000}});
  const ix=createIndexer({roots:[rootA,rootB],now:()=>T0+60000,sessionsRoot:null,missionsRoot:null});
  const first=await ix.update();
  assert.equal(first.runs.length,1);assert.equal(first.runs[0].turnCount,1);assert.equal(first.runs[0].updatedAt,iso(T0+9000));
  assert.deepEqual([first.diagnostics.scanned,first.index.runsLive,first.index.runsDuplicated],[2,1,1]);
  await writeRun(rootB,'fx-dup',{status:{turnCount:2,lastUpdate:T0+15000}});
  const second=await ix.update();
  assert.equal(second.runs.length,1);assert.equal(second.runs[0].turnCount,2);assert.equal(second.runs[0].updatedAt,iso(T0+15000));
 }finally{await rm(base,{recursive:true,force:true});}
});

test('missing fields stay null with a reason and nothing is guessed',async()=>{
 const {list:[root],base}=await roots();
 try{
  await mkdir(join(root,'fx-minimal'),{recursive:true});
  await writeFile(join(root,'fx-minimal','status.json'),JSON.stringify({runId:'fx-minimal',state:'running'}));
  const snapshot=await createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:null,missionsRoot:null}).update();
  const r=byId(snapshot,'fx-minimal');
  assert.deepEqual([r.agent,r.project,r.state,r.sessionId,r.parentRunId,r.stepCount],['Unknown agent','Unknown project','running',null,null,0]);
  assert.deepEqual([r.processTerminal,r.acceptance,r.tokenBreakdown,r.cost,r.exitCode,r.timedOut],[null,null,null,null,null,null]);
  assert.deepEqual([r.events,r.eventCounts,r.eventsIndexed,r.invalidEvents,r.eventsTruncated],[[],{},0,0,false]);
  assert.deepEqual(r.reasons,{parent:'no-parent-recorded',mission:'no-mission-pointer',session:'no-session-id',childSession:'no-child-session-file'});
  assert.deepEqual([r.children,r.parentPresent,r.childSessionParentId,r.model,r.summary.status,r.stale],[[],null,null,null,'unavailable',false]);
  assertNoPrivate(snapshot);
 }finally{await rm(base,{recursive:true,force:true});}
});

test('a deleted run directory leaves the live set and is reported missing; a stale run only gets the stale flag',async()=>{
 const {list:[root],base}=await roots();
 try{
  await writeRun(root,'fx-a');
  await writeRun(root,'fx-b',{status:{state:'running',endedAt:undefined}});
  const ix=createIndexer({roots:[root],now:()=>T0+300000,sessionsRoot:null,missionsRoot:null});
  const first=await ix.update();
  assert.deepEqual([byId(first,'fx-b').stale,byId(first,'fx-b').state],[true,'running']);
  assert.equal(byId(first,'fx-a').stale,false);
  await rm(join(root,'fx-a'),{recursive:true,force:true});
  const second=await ix.update();
  assert.deepEqual(second.runs.map(r=>r.id),['fx-b']);
  assert.deepEqual(second.index.missing,[{id:'fx-a',state:'completed',lastSeenAt:iso(T0+300000)}]);assert.equal(second.index.missingCount,1);
  assert.equal((await ix.update()).index.missing.length,0);
 }finally{await rm(base,{recursive:true,force:true});}
});

test('large event files start at their tail, flag truncation and stay within per-update limits',async()=>{
 const {list:[root],base}=await roots();
 try{
  let text='';for(let i=0;i<4000;i++)text+=JSON.stringify({type:'tool_execution_start',toolName:'read',toolCallId:'c'+i,ts:T0+i})+'\n';
  text+=JSON.stringify({type:'subagent.run.completed',status:'complete',ts:T0+5000})+'\n';
  await writeRun(root,'fx-big',{events:text});
  const window=text.slice(text.length-LIMITS.eventTailBytes).split('\n');window.shift();const expected=window.filter(Boolean).length;
  const whole=await createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:null,missionsRoot:null}).update();
  const r=byId(whole,'fx-big');
  assert.deepEqual([r.eventsTruncated,r.eventsIndexed,whole.index.eventBytesRead,whole.index.limited],[true,expected,LIMITS.eventTailBytes,false]);
  assert.deepEqual([r.events.length,r.events.at(-1).type,r.eventCounts['subagent.run.completed']],[80,'subagent.run.completed',1]);
  const ix=createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:null,missionsRoot:null,limits:{eventChunkBytes:1024}});
  let snapshot=await ix.update(),updates=1;
  assert.deepEqual([snapshot.index.eventBytesRead,snapshot.index.limited],[1024,true]);
  while(snapshot.index.limited){snapshot=await ix.update();assert.ok(++updates<200,'catches up');}
  assert.equal(byId(snapshot,'fx-big').eventsIndexed,expected);
 }finally{await rm(base,{recursive:true,force:true});}
});

test('the v0.1 fixture root yields identical v0.1 run fields under contractVersion 2',async()=>{
 const v3=join(fixtures,'v3');
 const [legacy,snapshot]=await Promise.all([scan({roots:[v3],now:T0+60000}),createIndexer({roots:[v3],now:()=>T0+60000,sessionsRoot:null,missionsRoot:null}).update()]);
 assert.deepEqual(snapshot.diagnostics,legacy.diagnostics);
 assert.deepEqual(snapshot.runs.map(r=>r.id),legacy.runs.map(r=>r.id));
 for(const old of legacy.runs){const r=byId(snapshot,old.id);for(const key of Object.keys(old))assert.deepEqual(r[key],old[key],`${old.id}.${key} unchanged`);}
 assert.ok(snapshot.runs.every(r=>r.sessionId===null&&r.reasons.session==='session-id-not-uuid-form'));
 assertNoPrivate(snapshot);
});

test('run-to-session correlation uses only the uuid of status.sessionId inside the sessions root',async()=>{
 const {list:[root],base}=await roots();const h=await home();
 try{
  await writeRun(root,'fx-child-a',{status:{sessionId:h.parentFile},sessionFile:h.childFile});
  await writeRun(root,'fx-outside',{status:{sessionId:join(base,'elsewhere','1760000000000_'+U3+'.jsonl')}});
  await writeRun(root,'fx-missing',{status:{sessionId:join(h.sessionsRoot,'x','1760000000000_00000000-0000-4000-8000-000000000004.jsonl')}});
  await symlink(h.parentFile,join(h.sessionsRoot,'x','1760000000000_'+U9+'.jsonl'));
  await writeRun(root,'fx-symlink',{status:{sessionId:join(h.sessionsRoot,'x','1760000000000_'+U9+'.jsonl')}});
  await writeRun(root,'fx-legacy',{status:{sessionId:'/sessions/example/parent-session.jsonl'}});
  await mkdir(join(h.sessionsRoot,'children','fx-link'),{recursive:true});
  await writeFile(join(h.sessionsRoot,'children','fx-link','session.jsonl'),JSON.stringify({type:'session',version:3,id:'c',timestamp:'2025-10-09T10:13:30.000Z',cwd:'/workspace/Example-Project',parentSession:'/sessions/example/1760000000000_'+U9+'.jsonl'})+'\n');
  await writeRun(root,'fx-link',{status:{sessionId:h.parentFile},sessionFile:join(h.sessionsRoot,'children','fx-link','session.jsonl')});
  await writeRun(root,'fx-nochild',{status:{sessionId:h.parentFile},sessionFile:null});
  const snapshot=await createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:h.sessionsRoot,missionsRoot:h.missionsRoot}).update();
  const a=byId(snapshot,'fx-child-a');
  assert.deepEqual([a.sessionId,a.childSessionParentId,a.reasons.session,a.reasons.childSession],[U1,U1,null,null]);
  assert.equal(byId(snapshot,'fx-outside').reasons.session,'session-outside-root');
  assert.equal(byId(snapshot,'fx-missing').reasons.session,'session-not-found');
  assert.equal(byId(snapshot,'fx-symlink').reasons.session,'session-unreadable');
  assert.equal(byId(snapshot,'fx-legacy').reasons.session,'session-id-not-uuid-form');
  const link=byId(snapshot,'fx-link');assert.equal(link.childSessionParentId,U9);assert.equal(link.reasons.session,'session-link-mismatch');
  assert.equal(byId(snapshot,'fx-nochild').reasons.childSession,'no-child-session-file');
  assert.equal(snapshot.sessions.length,4);
  const session=snapshot.sessions.find(s=>s.id===U1);
  assert.deepEqual([session.startedAt,session.project,session.parentSessionId,session.accessible,session.runCount,session.runIds],['2025-10-09T10:13:20.000Z','Example-Project',null,true,3,['fx-child-a','fx-link','fx-nochild']]);
  assert.deepEqual([session.entryCounts,session.goalIds,session.scan.enabled,session.scan.complete,session.modelChanges],[null,null,false,null,null]);
  assert.deepEqual(snapshot.sessions.map(x=>[x.id,x.accessible]).sort(),[[U1,true],[U3,false],['00000000-0000-4000-8000-000000000004',false],[U9,false]].sort());
  assert.deepEqual(snapshot.goals,[]);
  assertNoPrivate(snapshot);
 }finally{await rm(base,{recursive:true,force:true});await rm(h.base,{recursive:true,force:true});}
});

test('session scanning is opt-in: bounded and incremental when enabled, with counts and allowlisted metadata only',async()=>{
 const {list:[root],base}=await roots();const h=await home();
 try{
  await writeRun(root,'fx-child-a',{status:{sessionId:h.parentFile},sessionFile:h.childFile});
  const ix=createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:h.sessionsRoot,missionsRoot:h.missionsRoot,sessionScan:true,limits:{sessionChunkBytes:64}});
  const first=await ix.update();
  const s=first.sessions[0];
  assert.deepEqual([s.scan.enabled,s.scan.bytesRead,s.scan.complete,s.scan.bytesTotal],[true,64,false,(await readFile(h.parentFile)).length]);
  let snapshot=first,updates=1;
  while(!snapshot.sessions[0].scan.complete){snapshot=await ix.update();assert.ok(++updates<200,'session scan catches up');}
  const done=snapshot.sessions[0];
  assert.deepEqual(done.entryCounts,{session:1,message:1,model_change:1,thinking_level_change:1,custom:3,custom_message:1});
  assert.deepEqual(done.customTypeCounts,{'goal-state':2,'goal-history':1});
  assert.deepEqual([done.messageRoles,done.modelChanges,done.thinkingLevel,done.lastEntryAt,done.goalIds,done.scan.skippedLines,done.scan.invalidLines],[{user:1},[{at:'2025-10-09T10:13:22.000Z',model:'zai/glm-5.4'}],'max','2025-10-09T10:13:27.000Z',['goal-fx-1'],0,0]);
  assert.equal(snapshot.goals.length,1);assert.equal(snapshot.goals[0].summary.status,'withheld');
  assert.equal(snapshot.index.limited,false);
  assertNoPrivate(snapshot);
 }finally{await rm(base,{recursive:true,force:true});await rm(h.base,{recursive:true,force:true});}
});

test('goals come only from goal-state entries; the latest entry per goal wins; text is withheld unless enabled',async()=>{
 const {list:[root],base}=await roots();const h=await home();
 try{
  await writeRun(root,'fx-child-a',{status:{sessionId:h.parentFile},sessionFile:h.childFile});
  const off=await createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:h.sessionsRoot,missionsRoot:h.missionsRoot,sessionScan:true}).update();
  const [goal]=off.goals;
  assert.deepEqual([goal.sessionId,goal.goalId,goal.slug,goal.status,goal.phase,goal.tokensUsed,goal.budget,goal.timeStartedAt,goal.criterionCount,goal.summary.status],[U1,'goal-fx-1','fx-goal','completed','done',1234,5000,'2025-10-09T08:53:20.000Z',2,'withheld']);
  const on=await createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:h.sessionsRoot,missionsRoot:h.missionsRoot,sessionScan:true,summaries:true}).update();
  assert.deepEqual(on.goals[0].summary,{status:'available',reason:null,fields:{objective:'PRIVATE-OBJECTIVE for [path]',criteria:'tests pass\nPRIVATE-CRITERION'}});
  assertNoPrivate(off);assertNoPrivate(on,['/sessions/','/workspace/','/Users/','~/fx','@example']);
 }finally{await rm(base,{recursive:true,force:true});await rm(h.base,{recursive:true,force:true});}
});

test('mission pointers resolve only inside the missions root; missing, invalid, outside or symlinked records report a reason',async()=>{
 const {list:[root],base}=await roots();const h=await home();
 try{
  await writeRun(root,'fx-root',{pointer:{id:'mission-fx-1',dir:h.missionDir}});
  await writeRun(root,'fx-child-a',{pointer:{id:'mission-fx-1',dir:h.missionDir}});
  await writeRun(root,'fx-outside',{pointer:{id:'mission-fx-1',dir:join(base,'elsewhere')}});
  await writeRun(root,'fx-missing',{pointer:{id:'mission-none',dir:h.missionDir}});
  await writeRun(root,'fx-invalid',{pointer:{id:'mission-bad',dir:h.missionDir}});
  await writeFile(join(h.missionDir,'mission-bad.json'),'{bad');
  await writeRun(root,'fx-symlink',{pointer:{id:'mission-link',dir:h.missionDir}});
  await symlink(join(h.missionDir,'mission-fx-1.json'),join(h.missionDir,'mission-link.json'));
  await writeRun(root,'fx-nopointer');
  const snapshot=await createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:h.sessionsRoot,missionsRoot:h.missionsRoot}).update();
  assert.equal(snapshot.missions.length,1);
  const m=snapshot.missions[0];
  assert.deepEqual([m.id,m.status,m.record,m.usageTokens,m.runCount,m.artifactCount,m.runIds,m.liveRunIds,m.summary.status],['mission-fx-1','completed','present',1900,2,1,['fx-root','fx-child-a'],['fx-child-a','fx-root'],'withheld']);
  assert.deepEqual([byId(snapshot,'fx-root').missionId,byId(snapshot,'fx-root').reasons.mission,byId(snapshot,'fx-child-a').reasons.mission],['mission-fx-1',null,null]);
  assert.deepEqual([byId(snapshot,'fx-outside').reasons.mission,byId(snapshot,'fx-missing').reasons.mission,byId(snapshot,'fx-invalid').reasons.mission,byId(snapshot,'fx-symlink').reasons.mission,byId(snapshot,'fx-nopointer').reasons.mission,byId(snapshot,'fx-nopointer').missionId],['mission-pointer-outside-root','mission-not-found','mission-invalid','mission-unreadable','no-mission-pointer',null]);
  const unconfigured=await createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:h.sessionsRoot,missionsRoot:null}).update();
  assert.equal(byId(unconfigured,'fx-root').reasons.mission,'mission-pointer-outside-root');
  assertNoPrivate(snapshot);
 }finally{await rm(base,{recursive:true,force:true});await rm(h.base,{recursive:true,force:true});}
});

test('summaries are withheld by default and redacted when explicitly enabled',async()=>{
 const {list:[root],base}=await roots();const h=await home();
 try{
  await writeRun(root,'fx-root',{pointer:{id:'mission-fx-1',dir:h.missionDir}});
  await writeRun(root,'fx-child-a',{status:{sessionId:h.parentFile},sessionFile:h.childFile,pointer:{id:'mission-fx-1',dir:h.missionDir}});
  const off=await createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:h.sessionsRoot,missionsRoot:h.missionsRoot,sessionScan:true}).update();
  assert.ok([...off.runs,...off.missions,...off.goals].every(x=>x.summary.status==='withheld'));
  assertNoPrivate(off);
  const on=await createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:h.sessionsRoot,missionsRoot:h.missionsRoot,sessionScan:true,summaries:true}).update();
  assert.deepEqual(byId(on,'fx-child-a').summary,{status:'available',reason:null,fields:{task:'PRIVATE-TASK review [path] and mail [email]',label:'data'}});
  assert.deepEqual(on.missions[0].summary.fields,{title:'PRIVATE-MISSION build [path]',objective:'PRIVATE-OBJECTIVE',summary:'PRIVATE-SUMMARY see [url]'});
  assert.equal(on.goals[0].summary.fields.objective,'PRIVATE-OBJECTIVE for [path]');
  const text=JSON.stringify(on);
  for(const marker of ['@','~/','/Users/','/sessions/','http','[path]x'])assert.ok(!text.includes(marker),`opt-in snapshot must not contain ${marker}`);
  assert.ok(text.includes('PRIVATE-TASK'),'opt-in keeps the task text itself');
 }finally{await rm(base,{recursive:true,force:true});await rm(h.base,{recursive:true,force:true});}
});

test('the per-update byte budget bounds event and session reads across files',async()=>{
 const {list:[root],base}=await roots();const h=await home();
 try{
  let text='';for(let i=0;i<4000;i++)text+=JSON.stringify({type:'tool_execution_start',toolName:'read',ts:T0+i})+'\n';
  for(const id of ['fx-a','fx-b','fx-c'])await writeRun(root,id,{events:text,status:{sessionId:h.parentFile},sessionFile:h.childFile});
  const sessionBytes=(await readFile(h.parentFile)).length,expected=3*LIMITS.eventTailBytes+sessionBytes;
  const ix=createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:h.sessionsRoot,missionsRoot:h.missionsRoot,sessionScan:true,limits:{updateBytes:100000}});
  let total=0,updates=0,snapshot,first;
  do{snapshot=await ix.update();first??=snapshot;updates++;const read=snapshot.index.eventBytesRead+snapshot.index.sessionBytesRead;assert.ok(read<=100000,`update ${updates} reads ${read} bytes`);total+=read;}while(snapshot.index.limited&&updates<50);
  assert.deepEqual([snapshot.index.limited,updates,total],[false,2,expected]);
  const window=text.slice(text.length-LIMITS.eventTailBytes).split('\n');window.shift();
  const lines=window.filter(Boolean).length;
  assert.deepEqual(snapshot.runs.map(r=>r.eventsIndexed),[lines,lines,lines]);
  assert.deepEqual([snapshot.sessions[0].scan.complete,snapshot.goals.length],[true,1]);
  assert.deepEqual([first.index.pointerReads,first.index.headerReads,first.index.recordReads,snapshot.index.headerReads],[0,2,0,0]);
  const quiet=await ix.update();
  assert.deepEqual([quiet.index.statusReads,quiet.index.pointerReads,quiet.index.headerReads,quiet.index.recordReads,quiet.index.eventBytesRead,quiet.index.sessionBytesRead,quiet.index.truncations],[0,0,0,0,0,0,0]);
  assert.deepEqual(snapshot.index.missing,[]);
 }finally{await rm(base,{recursive:true,force:true});await rm(h.base,{recursive:true,force:true});}
});

test('an oversized event line is skipped once across chunks, and a partial first line is never counted after a tail start',async()=>{
 const {list:[root],base}=await roots();
 try{
  const small=event('tool_execution_start',{toolName:'read'});
  const big=JSON.stringify({type:'message_end',args:{text:'PRIVATE-BIG '+'x'.repeat(2500000)},ts:T0})+'\n';
  await writeRun(root,'fx-span',{events:small+big+small});
  const ix=createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:null,missionsRoot:null,limits:{eventTailBytes:Number.MAX_SAFE_INTEGER}});
  const first=await ix.update(),second=await ix.update(),third=await ix.update();
  const total=Buffer.byteLength(small+big+small);
  assert.deepEqual([first.index.eventBytesRead,second.index.eventBytesRead,third.index.eventBytesRead],[LIMITS.eventChunkBytes,LIMITS.eventChunkBytes,total-2*LIMITS.eventChunkBytes]);
  assert.deepEqual([byId(first,'fx-span').eventsIndexed,byId(second,'fx-span').eventsIndexed,byId(second,'fx-span').oversizeEvents,first.index.limited,third.index.limited],[1,1,1,true,false]);
  const r=byId(third,'fx-span');
  assert.deepEqual([r.eventsIndexed,r.oversizeEvents,r.invalidEvents,r.eventCounts,r.eventsTruncated,r.events.map(e=>e.type)],[2,1,0,{tool_execution_start:2},false,['tool_execution_start','tool_execution_start']]);
  const huge=JSON.stringify({type:'tool_execution_end',toolName:'read',result:{text:'PRIVATE-HUGE '+'y'.repeat(100000)},ts:T0});
  await writeRun(root,'fx-tail-big',{events:huge});
  await writeRun(root,'fx-tail-big-nl',{events:huge+'\n'+small});
  const tail=await createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:null,missionsRoot:null,limits:{eventLineBytes:32768}}).update();
  assert.deepEqual([byId(tail,'fx-tail-big').eventsIndexed,byId(tail,'fx-tail-big').oversizeEvents,byId(tail,'fx-tail-big').invalidEvents,byId(tail,'fx-tail-big').eventsTruncated],[0,0,0,true]);
  assert.deepEqual([byId(tail,'fx-tail-big-nl').eventsIndexed,byId(tail,'fx-tail-big-nl').oversizeEvents,byId(tail,'fx-tail-big-nl').events.at(-1).type],[1,0,'tool_execution_start']);
  assertNoPrivate(third);assertNoPrivate(tail);
 }finally{await rm(base,{recursive:true,force:true});}
});

test('a parent session that shrinks is re-scanned from its start under --session-scan',async()=>{
 const {list:[root],base}=await roots();const h=await home();
 try{
  await writeRun(root,'fx-child-a',{status:{sessionId:h.parentFile},sessionFile:h.childFile});
  const ix=createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:h.sessionsRoot,missionsRoot:h.missionsRoot,sessionScan:true});
  const first=await ix.update();
  assert.deepEqual([first.sessions[0].scan.complete,first.sessions[0].goalIds.length,first.goals.length],[true,1,1]);
  const header=(await readFile(h.parentFile,'utf8')).split('\n')[0];
  await writeFile(h.parentFile,header+'\n'+JSON.stringify({type:'message',id:'n1',parentId:null,timestamp:'2025-10-09T11:00:00.000Z',message:{role:'assistant',content:[{type:'text',text:'PRIVATE-SHRINK'}]}})+'\n');
  const second=await ix.update();
  const s=second.sessions[0];
  assert.deepEqual([second.index.truncations,s.entryCounts,s.goalIds,s.scan.complete,s.lastEntryAt,second.goals.length],[1,{session:1,message:1},[],true,'2025-10-09T11:00:00.000Z',0]);
  assertNoPrivate(second);
 }finally{await rm(base,{recursive:true,force:true});await rm(h.base,{recursive:true,force:true});}
});

test('reasons follow the live set across updates: an expired parent, a resolved link mismatch, child header failures',async()=>{
 const {list:[root],base}=await roots();const h=await home();
 try{
  await writeRun(root,'fx-root');
  await writeRun(root,'fx-child-a',{status:{parentWorkflowRunId:'fx-root',sessionId:h.parentFile},sessionFile:h.childFile});
  const childDir=async(name,lines)=>{await mkdir(join(h.sessionsRoot,'children',name),{recursive:true});const p=join(h.sessionsRoot,'children',name,'session.jsonl');await writeFile(p,lines);return p;};
  const bad=await childDir('fx-bad',JSON.stringify({type:'message',id:'c0'})+'\n');
  await writeRun(root,'fx-bad-header',{status:{sessionId:h.parentFile},sessionFile:bad});
  const legacy=await childDir('fx-legacy',JSON.stringify({type:'session',version:3,id:'c',timestamp:'2025-10-09T10:13:30.000Z',cwd:'/workspace/Example-Project',parentSession:'/sessions/example/parent-session.jsonl'})+'\n');
  await writeRun(root,'fx-legacy-header',{status:{sessionId:h.parentFile},sessionFile:legacy});
  const link=await childDir('fx-link',JSON.stringify({type:'session',version:3,id:'c',timestamp:'2025-10-09T10:13:30.000Z',cwd:'/workspace/Example-Project',parentSession:'/sessions/example/1760000000000_'+U9+'.jsonl'})+'\n');
  await writeRun(root,'fx-link',{status:{sessionId:h.parentFile},sessionFile:link});
  const ix=createIndexer({roots:[root],now:()=>T0+60000,sessionsRoot:h.sessionsRoot,missionsRoot:h.missionsRoot});
  const first=await ix.update();
  assert.deepEqual([byId(first,'fx-child-a').parentPresent,byId(first,'fx-child-a').reasons.parent,byId(first,'fx-bad-header').reasons.childSession,byId(first,'fx-legacy-header').reasons.childSession,byId(first,'fx-link').reasons.session,byId(first,'fx-link').childSessionParentId],[true,null,'child-header-invalid','parent-session-not-uuid-form','session-link-mismatch',U9]);
  await rm(join(root,'fx-root'),{recursive:true,force:true});
  const second=await ix.update();
  assert.deepEqual([byId(second,'fx-child-a').parentPresent,byId(second,'fx-child-a').reasons.parent],[false,'parent-not-in-live-set']);
  // while the mismatch is still active, a session-level failure wins
  await rm(h.parentFile);
  const failed=await ix.update();
  assert.deepEqual([byId(failed,'fx-link').reasons.session,byId(failed,'fx-link').childSessionParentId],['session-not-found',U9]);
  await cp(join(fixtures,'sessions',SESSION_FILE),h.parentFile);
  await writeFile(link,JSON.stringify({type:'session',version:3,id:'c',timestamp:'2025-10-09T10:13:40.000Z',cwd:'/workspace/Example-Project',parentSession:'/sessions/example/1760000000000_'+U1+'.jsonl'})+'\n');
  await utimes(link,T0/1000+50,T0/1000+50);
  const third=await ix.update();
  assert.deepEqual([byId(third,'fx-link').reasons.session,byId(third,'fx-link').childSessionParentId],[null,U1]);
  await rm(h.parentFile);
  const fourth=await ix.update();
  assert.deepEqual([byId(fourth,'fx-link').reasons.session,byId(fourth,'fx-child-a').reasons.session],['session-not-found','session-not-found']);
  assert.equal(fourth.sessions[0].accessible,false);
 }finally{await rm(base,{recursive:true,force:true});await rm(h.base,{recursive:true,force:true});}
});

test('PCC-005: quota reader feeds the snapshot and two readings produce an observed per-run delta',async()=>{
 const {list:[root],base}=await roots();
 try{
  await writeRun(root,'fx-a',{events:[event('subagent.run.started'),event('tool_execution_start',{toolName:'read'})]});
  let clock=T0;
  const baseReading={
   status:'ok',source:'ollama-com',reason:'ok',httpStatus:null,retryAt:null,
   sessionResetsAt:null,weeklyResetsAt:null,purchasedCreditUsd:null,
  };
  const reading={...baseReading,checkedAt:iso(T0),sessionUsedPercent:20,weeklyUsedPercent:10};
  const reading2={...baseReading,checkedAt:iso(T0+5000),sessionUsedPercent:24.5,weeklyUsedPercent:12};
  const calls=[];
  const reader={read:async()=>{calls.push(clock);return clock===T0?reading:reading2;}};
  const ix=createIndexer({roots:[root],now:()=>clock,sessionsRoot:null,missionsRoot:null,quotaReader:reader});
  const first=await ix.update();
  assert.equal(calls.length,1);
  assert.deepEqual(first.quota,reading);
  assert.equal(first.efficiency.models[0].observedQuotaDelta.available,false);
  // Second update: same checkedAt → reader still called, but no new sample (cache/baseline)
  clock=T0+5000;
  const second=await ix.update();
  assert.equal(calls.length,2);
  assert.deepEqual(second.efficiency.models[0].observedQuotaDelta,{sessionPctDelta:4.5,weeklyPctDelta:2,available:true,reason:'observed-quota-delta'});
  // Third update: reading unchanged → identical delta
  const third=await ix.update();
  assert.equal(calls.length,3);
  assert.deepEqual(third.efficiency.models[0].observedQuotaDelta,{sessionPctDelta:4.5,weeklyPctDelta:2,available:true,reason:'observed-quota-delta'});
  // Indexer without reader: quota stays null and observedQuotaDelta is unavailable (reason: adapter unavailable)
  const fourth=await createIndexer({roots:[root],now:()=>clock,sessionsRoot:null,missionsRoot:null}).update();
  assert.equal(fourth.quota,null);
  assert.equal(fourth.efficiency.models[0].observedQuotaDelta.available,false);
  assert.equal(fourth.efficiency.models[0].observedQuotaDelta.reason,'quota-adapter-unavailable');
 }finally{await rm(base,{recursive:true,force:true});}
});

test('PCC-008: snapshot diagnostics carry the discovery state and truncated-listing count: path-free and stable across quiet updates',async()=>{
 const base=await tmp();
 try{
  const root=join(base,'temp-found','pi-subagents-fx','async-subagent-runs');
  await writeRun(root,'fx-a',{events:[event('subagent.run.started')]});
  const empty=join(base,'temp-empty');await mkdir(empty);
  const absent=join(base,'temp-absent');
  const opts={now:()=>T0+60000,sessionsRoot:null,missionsRoot:null};
  const explicit=await createIndexer({...opts,roots:[root]}).update();
  assert.deepEqual(explicit.diagnostics,{roots:1,scanned:1,unreadable:0,statusless:0,limited:false,discovery:'configured',truncatedListings:0});
  const found=await createIndexer({...opts,tempDir:join(base,'temp-found')}).update();
  assert.deepEqual(found.diagnostics,{roots:1,scanned:1,unreadable:0,statusless:0,limited:false,discovery:'roots-found',truncatedListings:0});
  assert.deepEqual(found.runs.map(r=>r.id),['fx-a']);
  const none=await createIndexer({...opts,tempDir:empty}).update();
  assert.deepEqual([none.diagnostics,none.runs],[{roots:0,scanned:0,unreadable:0,statusless:0,limited:false,discovery:'no-roots',truncatedListings:0},[]]);
  const unreadable=await createIndexer({...opts,tempDir:absent}).update();
  assert.deepEqual(unreadable.diagnostics,{roots:0,scanned:0,unreadable:0,statusless:0,limited:false,discovery:'temp-unreadable',truncatedListings:0});
  // Quiet updates keep the diagnostics identical, so the SSE digest does not change.
  const ix=createIndexer({...opts,tempDir:join(base,'temp-found')});
  const first=await ix.update(),second=await ix.update();
  assert.deepEqual(first.diagnostics,second.diagnostics);
  // Demo never scans: its literal says so.
  const {demo}=await import('../dist/server/demo.js');
  const d=demo(T0).diagnostics;
  assert.deepEqual([d.discovery,d.truncatedListings,d.roots],['demo',0,0]);
  for(const snapshot of [explicit,found,none,unreadable]){
   const text=JSON.stringify(snapshot.diagnostics);
   for(const marker of [base,tmpdir(),'pi-subagents','temp-found','temp-absent'])assert.ok(!text.includes(marker),'diagnostics carry no path or directory name');
  }
  assertNoPrivate(found);
 }finally{await rm(base,{recursive:true,force:true});}
});
