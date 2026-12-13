import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {scan} from '../src/collector.mjs';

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
 assert.deepEqual(s.diagnostics,{roots:1,scanned:5,unreadable:0,statusless:1,limited:false});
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
