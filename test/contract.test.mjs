import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {scan,normalizeRun,parseEvents,date as contractDate} from '../dist/server/collector.js';

// Sanitized synthetic fixtures mirroring pi-subagents 0.90.0 lifecycleArtifactVersion 3 shapes
// (see test/fixtures/v3/README.md and docs/ARTIFACTS.md). PRIVATE-* markers prove exclusion.
const fixtures=fileURLToPath(new URL('./fixtures/v3/',import.meta.url));
const T0=1760000000000;
const iso=ms=>new Date(ms).toISOString();
const byId=(runs,id)=>{const r=runs.find(x=>x.id===id);assert.ok(r,`run ${id} discovered`);return r;};
const PRIVATE=['PRIVATE-','/sessions/','/workspace/','/runs/','/example/'];
const assertNoPrivate=value=>{const text=JSON.stringify(value);for(const marker of PRIVATE)assert.ok(!text.includes(marker),`snapshot must not contain ${marker}`);};

test('verified v3 fixtures normalize to the documented contract without inventing fields',async()=>{
 const s=await scan({roots:[fixtures],now:T0+60000});
 assert.deepEqual(s.diagnostics,{roots:1,scanned:5,unreadable:0,statusless:1,limited:false,discovery:'configured',truncatedListings:0});
 assert.deepEqual(s.runs.map(r=>r.id),['fx-complete','fx-failed','fx-running','fx-stopped']);
 const c=byId(s.runs,'fx-complete');
 assert.equal(c.agent,'data');assert.equal(c.model,'zai/glm-5.4');assert.equal(c.thinking,'high');assert.equal(c.state,'completed');
 assert.equal(c.project,'Example-Project');assert.equal(c.tokens,1500);assert.equal(c.durationMs,9000);assert.equal(c.toolCount,1);assert.equal(c.turnCount,2);assert.equal(c.stepCount,1);
 assert.equal(c.startedAt,iso(T0));assert.equal(c.updatedAt,iso(T0+9500));assert.equal(c.endedAt,iso(T0+9000));assert.equal(c.sessionId,null);assert.equal(c.graph,null);assert.equal(c.stale,false);
 assert.equal(c.events.length,13);
 const find=(r,type)=>{const e=r.events.find(x=>x.type===type);assert.ok(e,`event ${type} present`);return e;};
 assert.deepEqual(find(c,'subagent.run.started'),{type:'subagent.run.started',at:iso(T0),tool:null,state:null});
 assert.deepEqual(find(c,'tool_execution_start'),{type:'tool_execution_start',at:iso(T0+200),tool:'read',state:null});
 assert.deepEqual(find(c,'subagent.run.completed'),{type:'subagent.run.completed',at:iso(T0+9000),tool:null,state:'completed'});
 assert.deepEqual(find(c,'subagent.control'),{type:'subagent.control',at:null,tool:null,state:null});
 assert.ok(c.events.filter(e=>e.type!=='subagent.control').every(e=>e.at!==null));
 const r=byId(s.runs,'fx-running');
 assert.equal(r.state,'running');assert.equal(r.endedAt,null);assert.equal(r.durationMs,null);assert.equal(r.tokens,400);assert.equal(r.model,'zai/glm-5.4:max');assert.equal(r.thinking,'max');
 assert.equal(r.toolCount,null);assert.equal(r.turnCount,1);assert.equal(r.stale,false);
 assert.equal(r.events.length,5);assert.equal(r.events.at(-1).tool,'bash');assert.ok(r.events.every(e=>e.at!==null));
 const f=byId(s.runs,'fx-failed');
 assert.equal(f.state,'failed');assert.equal(f.thinking,null);assert.equal(f.tokens,600);assert.equal(f.durationMs,4000);assert.equal(f.model,'zai/glm-5.4');
 assert.equal(f.events.at(-1).type,'subagent.run.completed');assert.equal(f.events.at(-1).state,'failed');
 const st=byId(s.runs,'fx-stopped');
 assert.equal(st.state,'stopped');assert.equal(st.toolCount,null);assert.equal(st.tokens,200);assert.equal(st.durationMs,2000);assert.equal(st.model,'ollama/minimax-m3:cloud');assert.equal(st.thinking,'off');
 assert.equal(st.events.at(-1).state,'stopped');
 assertNoPrivate(s);
});

test('stale marker follows the verified running shape as time passes',async()=>{
 const later=await scan({roots:[fixtures],now:T0+300000});
 assert.equal(byId(later.runs,'fx-running').stale,true);
 assert.equal(byId(later.runs,'fx-complete').stale,false);
});

test('large event files are read from the tail only and keep the terminal event',async()=>{
 const tmp=await mkdtemp(join(tmpdir(),'pcc-contract-'));
 try{
  const root=join(tmp,'pi-subagents-fx','async-subagent-runs'),dir=join(root,'fx-tail');
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'status.json'),await readFile(join(fixtures,'fx-complete','status.json')));
  const lines=[];
  for(let i=0;i<1200;i++)lines.push(JSON.stringify({type:'tool_execution_start',toolCallId:'c'+i,toolName:'read',args:{path:'PRIVATE-ARGS'},observedAt:T0+i}));
  lines.push(JSON.stringify({type:'subagent.run.completed',lifecycleArtifactVersion:3,ts:T0+9000,runId:'fx-complete',status:'complete',durationMs:9000}));
  const text=lines.join('\n')+'\n';
  assert.ok(Buffer.byteLength(text)>65536,'fixture exceeds the 64 KiB tail window');
  await writeFile(join(dir,'events.jsonl'),text);
  const s=await scan({roots:[root],now:T0+60000});
  assert.equal(s.diagnostics.scanned,1);
  const run=byId(s.runs,'fx-complete');
  assert.equal(run.events.length,80);assert.ok(run.events.every(e=>e.at!==null));
  assert.equal(run.events[0].tool,'read');assert.equal(run.events.at(-1).type,'subagent.run.completed');assert.equal(run.events.at(-1).state,'completed');
  assertNoPrivate(s);
 }finally{await rm(tmp,{recursive:true,force:true});}
});

test('fixtures are sanitized: synthetic identifiers and paths only',async()=>{
 const walk=async d=>{const out=[];for(const e of await readdir(d,{withFileTypes:true})){if(e.isDirectory())out.push(...await walk(join(d,e.name)));else out.push(join(d,e.name));}return out;};
 const files=await walk(fixtures);
 assert.ok(files.length>=10,'fixture tree present');
 for(const file of files){
  const text=await readFile(file,'utf8');
  const name=file.slice(fixtures.length);
  assert.ok(!/\/Users\/|\/private\/|\/var\/folders|\/home\/|\.pi\/agent|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.test(text),`no real paths or generated ids in ${name}`);
 }
});

// ---- contractVersion 2 (PCC-002): additive contract, redaction and new fixture directories ----
import {CONTRACT_VERSION,REASONS,normalizeRunV2,normalizeEvent,normalizeMission,normalizeSessionHeader,normalizeSessionEntry,normalizeGoal,redact,summarize,sessionKey} from '../dist/server/contract.js';
const fixtureRoot=fileURLToPath(new URL('./fixtures/',import.meta.url));
const rawRun=async id=>JSON.parse(await readFile(join(fixtures,id,'status.json'),'utf8'));

test('contract v2 run keeps every v0.1 field identical and adds explicit nulls with reasons',async()=>{
 assert.equal(CONTRACT_VERSION,2);
 const expected={'fx-complete':['observed','attested',0],'fx-failed':['observed','rejected',1],'fx-running':['pending',null,null],'fx-stopped':['observed','not-required',null]};
 for(const [id,[terminal,acceptance,exitCode]] of Object.entries(expected)){
  const raw=await rawRun(id),old=normalizeRun(raw,id),next=normalizeRunV2(raw,id);
  for(const key of Object.keys(old))assert.deepEqual(next[key],old[key],`${id}.${key} unchanged`);
  assert.equal(next.sessionId,null);assert.equal(next.reasons.session,'session-id-not-uuid-form');
  assert.deepEqual([next.parentRunId,next.parentPresent,next.workflowKey,next.missionId,next.children,next.childSessionParentId],[null,null,null,null,[],null]);
  assert.deepEqual([next.reasons.parent,next.reasons.mission,next.reasons.childSession],['no-parent-recorded','no-mission-pointer','no-child-session-file']);
  const runner=(raw.processTerminal.instances??[]).find(i=>i.kind==='runner')??{};
  assert.deepEqual([next.processTerminal.state,next.processTerminal.exitCode,next.processTerminal.observedAt,next.acceptance?.status??null,next.exitCode,next.timedOut],[terminal,runner.exitCode??null,contractDate(raw.processTerminal.observedAt),acceptance,exitCode,null]);
  const t=raw.totalTokens,c=raw.totalCost;
  assert.deepEqual(next.tokenBreakdown,t&&typeof t==='object'?{input:t.input,output:t.output,window:t.window,windowPeak:t.windowPeak}:null);
  assert.deepEqual(next.cost,c&&typeof c==='object'?{costUsd:c.costUsd,inputTokens:c.inputTokens,outputTokens:c.outputTokens}:null);
  assert.deepEqual([next.events,next.eventCounts,next.eventsIndexed,next.invalidEvents,next.oversizeEvents,next.eventsTruncated,next.graph],[[],{},0,0,0,false,null]);
  assert.equal(next.summary.status,'withheld');
 }
});

test('normalizeEvent matches parseEvents for every fixture line and keeps no payload',async()=>{
 for(const id of ['fx-complete','fx-failed','fx-running','fx-stopped']){
  for(const line of (await readFile(join(fixtures,id,'events.jsonl'),'utf8')).split('\n')){
   if(!line)continue;
   const event=normalizeEvent(JSON.parse(line));
   assert.deepEqual(event,parseEvents(line+'\n')[0]);
   assert.deepEqual(Object.keys(event),['type','at','tool','state']);
  }
 }
 assert.deepEqual([normalizeEvent(null),normalizeEvent([1]),normalizeEvent({}),normalizeEvent({type:123}),normalizeEvent('x')],[null,null,null,null,null]);
 assert.ok(!JSON.stringify(normalizeEvent({type:'tool_execution_start',toolName:'bash',args:{cmd:'PRIVATE-ARGS'},observedAt:T0})).includes('PRIVATE'));
});

test('redactor removes paths, emails, urls, secrets and long tokens and bounds length',()=>{
 assert.equal(redact('Read /Users/alice/secret/key.txt please'),'Read [path] please');
 assert.equal(redact('open ~/fx/repo/x and /private/var/y then src/a/b/c.ts ok'),'open [path] and [path] then [path] ok');
 assert.equal(redact('mail me at bob@example.com now'),'mail me at [email] now');
 assert.equal(redact('see https://example.com/x?token=abc'),'see [url]');
 assert.equal(redact('API_KEY=abcd1234 run'),'API_KEY=[redacted] run');
 assert.equal(redact('sk-abcdefghijklmnopqrstuvwx'),'[token]');
 assert.equal(redact('hash 0123456789abcdef0123456789abcdef'),'hash [token]');
 assert.equal(redact('C:\\Users\\bob\\x.txt end'),'[path] end');
 assert.equal(redact('Do the thing'),'Do the thing');
 assert.equal(redact('fix a/b and c/d/e now'),'fix a/b and [path] now');
 assert.equal(redact('   '),'');
 assert.deepEqual([redact(42),redact(null),redact({})],[null,null,null]);
 const long=redact('word '.repeat(200));
 assert.ok(long.length<=281&&long.endsWith('\u2026'));
 assert.equal(redact('one\ntwo\n\n\tthree  four'),'one\ntwo\nthree four');
});

test('summary is withheld by default, unavailable without source text, redacted on opt-in',async()=>{
 assert.deepEqual(summarize({},{task:'PRIVATE'}),{status:'withheld',reason:'summaries-disabled',fields:{}});
 assert.deepEqual(summarize({summaries:true},{task:undefined,label:''}),{status:'unavailable',reason:'no-source-text',fields:{}});
 assert.deepEqual(summarize({summaries:true},{task:'   '}),{status:'unavailable',reason:'no-source-text',fields:{}});
 assert.deepEqual(summarize({summaries:true},{task:'\u0001\u0002'}),{status:'unavailable',reason:'redacted-empty',fields:{}});
 assert.deepEqual(summarize({summaries:true},{task:'~/only/a/path'}),{status:'available',reason:null,fields:{task:'[path]'}});
 assert.deepEqual(summarize({summaries:true},{task:'PRIVATE-PROMPT',label:'data'}),{status:'available',reason:null,fields:{task:'PRIVATE-PROMPT',label:'data'}});
 assert.equal(normalizeRunV2(await rawRun('fx-complete'),'fx-complete').summary.status,'withheld');
 assert.deepEqual(normalizeRunV2(await rawRun('fx-complete'),'fx-complete',{summaries:true}).summary,{status:'available',reason:null,fields:{task:'PRIVATE-PROMPT',label:'data'}});
 assert.deepEqual(normalizeRunV2({runId:'x',steps:[{description:'only ~/fx/here'}]},'x',{summaries:true}).summary,{status:'available',reason:null,fields:{task:'only [path]'}});
});

test('mission, session header and goal normalizers keep paths and text out',()=>{
 const mission=normalizeMission({schemaVersion:1,id:'mission-fx-1',title:'PRIVATE-MISSION',objective:'PRIVATE-OBJECTIVE',summary:'PRIVATE-SUMMARY',status:'completed',cwd:'/workspace/Example-Project',ownerSessionId:'PRIVATE-OWNER',createdAt:'2025-10-09T10:13:20.000Z',updatedAt:'2025-10-09T11:00:00.000Z',runs:[{runId:'fx-root',asyncDir:'/runs/fx-root',usage:{tokens:1500}},{runId:'fx-child-a',asyncDir:'/runs/fx-child-a',usage:{tokens:400}},{runId:'fx-root',usage:{tokens:1}}],workflowChildren:[],decisions:[],receipts:[],artifacts:[{kind:'status',path:'/runs/fx-root/status.json'}]});
 const text=JSON.stringify(mission);
 for(const marker of ['PRIVATE','/runs/','owner','asyncDir','"path"'])assert.ok(!text.includes(marker),marker);
 assert.deepEqual([mission.id,mission.status,mission.project,mission.runIds,mission.runCount,mission.artifactCount,mission.decisionCount,mission.usageTokens,mission.summary.status],['mission-fx-1','completed','Example-Project',['fx-root','fx-child-a'],2,1,0,1900,'withheld']);
 const odd=normalizeMission({id:'m',status:'weird status!',runs:'no',title:'T'},null,{summaries:true});
 assert.deepEqual([odd.runCount,odd.workflowChildCount,odd.usageTokens,odd.status,odd.summary.fields.title],[0,null,null,'unknown','T']);
 assert.equal(normalizeMission('nope'),null);assert.equal(normalizeMission({id:'../x'}),null);assert.deepEqual(normalizeMission({id:'ok'}),{id:'ok',status:'unknown',project:null,createdAt:null,updatedAt:null,runIds:[],runCount:0,workflowChildCount:null,decisionCount:null,receiptCount:null,artifactCount:null,usageTokens:null,summary:{status:'unavailable',reason:'no-source-text',fields:{}}});
 assert.deepEqual(normalizeSessionHeader({type:'session',version:3,id:'x',timestamp:'2025-10-09T10:13:20.000Z',cwd:'/workspace/Example-Project',parentSession:'/sessions/x/1760000000000_00000000-0000-4000-8000-000000000009.jsonl'}),{id:'x',version:3,startedAt:'2025-10-09T10:13:20.000Z',project:'Example-Project',parentSessionId:'00000000-0000-4000-8000-000000000009'});
 assert.equal(normalizeSessionHeader({type:'message'}),null);
 const goal=normalizeGoal({goalId:'goal-fx-1',status:'completed',phase:'done',tokensUsed:1234,slug:'fx-goal',objective:'PRIVATE-OBJECTIVE',successCriteria:['tests pass','PRIVATE-CRITERION'],budget:5000,timeStartedAt:1760000000000});
 assert.deepEqual([goal.goalId,goal.status,goal.tokensUsed,goal.budget,goal.criterionCount,goal.timeStartedAt,goal.summary.status],['goal-fx-1','completed',1234,5000,2,'2025-10-09T08:53:20.000Z','withheld']);
 assert.ok(!JSON.stringify(goal).includes('PRIVATE'));
 const open=normalizeGoal({goalId:'g',objective:'x ~/y',successCriteria:['a','b'],budget:{}},{summaries:true});
 assert.deepEqual([open.budget,open.summary.status,open.summary.fields.objective,open.summary.fields.criteria],[null,'available','x [path]','a\nb']);
 assert.deepEqual([normalizeGoal({goalId:'g',slug:'fix-the-thing'}).slug,normalizeGoal({goalId:'g',slug:'fix the Private thing'}).slug,normalizeGoal({goalId:'g',slug:'a'.repeat(65)}).slug,normalizeGoal({goalId:'g',slug:'Mixed_Case'}).slug],['fix-the-thing',null,null,null]);
 assert.deepEqual([sessionKey('/sessions/x/2026-12-13T09-52-56-447Z_00000000-0000-4000-8000-000000000001.jsonl'),sessionKey('plain-id'),sessionKey('/sessions/example/parent-session.jsonl'),sessionKey(42),sessionKey('..'),normalizeRunV2({runId:'x',sessionId:'plain-id'}).sessionId],['00000000-0000-4000-8000-000000000001',null,null,null,null,'plain-id']);
 assert.deepEqual([normalizeGoal({goalId:'g',status:'fix bug',phase:'a/b'}).status,normalizeGoal({goalId:'g',status:'fix bug',phase:'a/b'}).phase,normalizeMission({id:'m',status:'in progress'}).status,normalizeMission({id:'m',status:'active'}).status,normalizeRunV2({runId:'x',steps:[{acceptance:{status:'attested',evidenceStatus:'PRIVATE evidence'}}]}).acceptance.evidenceStatus,normalizeSessionEntry({type:'custom',customType:'goal state',timestamp:T0}).customType,normalizeSessionEntry({type:'custom',customType:'goal-state',timestamp:T0}).customType],[null,null,'unknown','active',null,null,'goal-state']);
 assert.ok(Object.values(REASONS).every(Array.isArray));
});

test('new fixture directories are sanitized and use only the synthetic uuid family',async()=>{
 const walk=async d=>{const out=[];for(const e of await readdir(d,{withFileTypes:true})){if(e.isDirectory())out.push(...await walk(join(d,e.name)));else out.push(join(d,e.name));}return out;};
 let files=0;
 for(const name of ['sessions','missions']){
  for(const file of await walk(join(fixtureRoot,name))){
   files++;
   const rel=file.slice(fixtureRoot.length),text=await readFile(file,'utf8');
   assert.ok(!/\/Users\/|\/private\/|\/var\/folders|\/home\/|\.pi\/agent/.test(text),`no real paths in ${rel}`);
   for(const id of text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g)??[])assert.match(id,/^00000000-0000-4000-8000-0000000000\d\d$/,`synthetic uuid only in ${rel}`);
   if(rel.endsWith('.jsonl'))assert.ok(!/[\r\n]/.test(text.slice(0,text.indexOf('\n'))),'session header is one line');
  }
 }
 assert.ok(files>=5,'both fixture directories present');
});
