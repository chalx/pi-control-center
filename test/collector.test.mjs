import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,mkdir,writeFile,symlink,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {execFileSync} from 'node:child_process';import {scan,normalizeRun,normalizeGraph,parseEvents,discoverRoots,discoverRootsDetailed,listDirs} from '../dist/server/collector.js';import {makeServer} from '../dist/server/server.js';
import {createIndexer} from '../dist/server/indexer.js';import {DIR_LISTING_CAP} from '../dist/shared/constants.js';
test('normalizes documented status and excludes sensitive arbitrary fields',()=>{const r=normalizeRun({runId:'abc',state:'running',cwd:'/Users/test/Example-Project',steps:[{agent:'data',model:'ollama/minimax-m3:cloud'}],totalTokens:123,apiKey:'secret',task:'secret prompt'},'other');assert.equal(r.agent,'data');assert.equal(r.project,'Example-Project');assert.equal(r.tokens,123);assert.ok(!JSON.stringify(r).includes('secret'));assert.equal(r.thinking,null)});
test('never invents graph edges; unsupported graphs are unknown',()=>{assert.equal(normalizeGraph({nodes:[{id:'a'}],edges:[{source:'a',target:'missing'}]}),null);assert.deepEqual(normalizeGraph({nodes:[{id:'a'},{id:'b'}],edges:[]}).edges,[]);assert.equal(normalizeGraph({nodes:[{id:'a'},{id:'a'}],edges:[]}),null)});
test('events expose metadata not arguments or output, ignore partial JSON',()=>{const r=parseEvents(`partial\n${JSON.stringify({type:'tool_execution_start',toolName:'bash',arguments:{cmd:'secret'}})}\n{`,true);assert.equal(r.length,1);assert.equal(r[0].tool,'bash');assert.ok(!JSON.stringify(r).includes('secret'))});
test('discover and scan documented temp layout, skip symlink and corrupt status',async()=>{const tmp=await mkdtemp(join(tmpdir(),'pcc-test-'));try{const root=join(tmp,'pi-subagents-test','async-subagent-runs');await mkdir(join(root,'run-a'),{recursive:true});await mkdir(join(root,'run-b'));await mkdir(join(root,'run-c'));await mkdir(join(root,'run-d'));await writeFile(join(root,'run-a','status.json'),JSON.stringify({id:'run-a',state:'running',agent:'domain',lastUpdate:'2026-01-01T00:00:00Z'}));await writeFile(join(root,'run-a','events.jsonl'),'{"type":"subagent.run.started"}\n');await writeFile(join(root,'run-b','status.json'),'{bad');await symlink(join(root,'run-a','status.json'),join(root,'run-c','status.json'));assert.deepEqual(await discoverRoots(tmp),[root]);const s=await scan({roots:[root],now:Date.parse('2026-01-02')});assert.equal(s.runs.length,1);assert.equal(s.runs[0].stale,true);assert.equal(s.runs[0].events.length,1);assert.equal(s.diagnostics.unreadable,2);assert.equal(s.diagnostics.statusless,1);}finally{await rm(tmp,{recursive:true,force:true})}});
test('HTTP local demo API and security guards',async()=>{const s=makeServer({demoMode:true});await new Promise(r=>s.listen(0,'127.0.0.1',r));const url=`http://127.0.0.1:${s.address().port}`;try{const result=await fetch(`${url}/api/snapshot`);assert.equal(result.status,200);assert.equal((await result.json()).mode,'demo');assert.equal((await fetch(`${url}/api/snapshot`,{method:'POST'})).status,405);assert.equal((await fetch(`${url}/api/snapshot`,{headers:{Origin:'https://example.com'}})).status,403);assert.equal((await fetch(`${url}/../../etc/passwd`)).status,404);assert.equal((await fetch(`${url}/`)).status,200);}finally{await new Promise(r=>s.close(r))}});
test('normalizes verified v3 status and event shapes without inventing fields',()=>{const T0=1760000000000;const step={agent:'planner',status:'complete',model:'zai/glm-5.4',thinking:'high',launchModel:'zai/glm-5.4:high',resolvedModel:{provider:'zai',model:'glm-5.4'},tokens:{input:1200,output:300,total:1500,window:900,windowPeak:900},durationMs:9000,exitCode:0};const r=normalizeRun({runId:'v3',state:'complete',sessionId:'/sessions/example/parent.jsonl',cwd:'/workspace/Example-Project',startedAt:T0,lastUpdate:T0+9500,endedAt:T0+9000,totalTokens:{input:1200,output:300,total:1500,window:900,windowPeak:900},turnCount:2,toolCount:1,steps:[step]});assert.equal(r.tokens,1500);assert.equal(r.durationMs,9000);assert.equal(r.model,'zai/glm-5.4');assert.equal(r.thinking,'high');assert.equal(r.state,'completed');assert.equal(r.startedAt,new Date(T0).toISOString());assert.equal(r.sessionId,null);const running=normalizeRun({runId:'v3r',state:'running',sessionId:'/sessions/x.jsonl',startedAt:T0,lastUpdate:T0+1000,totalTokens:{input:100,output:0,total:100},steps:[{agent:'planner',status:'running',model:'x/y:max',launchModel:'x/y:max',thinking:'max',tokens:{input:100,output:0,total:100}}]});assert.equal(running.tokens,100);assert.equal(running.durationMs,null);assert.equal(running.model,'x/y:max');assert.equal(running.endedAt,null);const pref=normalizeRun({runId:'v3p',state:'running',steps:[{status:'running',model:'zai/glm-5.4:high',resolvedModel:{provider:'zai',model:'glm-5.4'}}]});assert.equal(pref.model,'zai/glm-5.4');const empty=normalizeRun({runId:'v3e',steps:[{status:'running',model:'zai/glm-5.4:high',resolvedModel:{provider:'',model:'glm-5.4'}}]});assert.equal(empty.model,'zai/glm-5.4:high');assert.equal(normalizeRun({runId:'v3u',usage:{totalTokens:7}}).tokens,7);assert.equal(normalizeRun({runId:'v3s',steps:[{tokens:{total:9}}]}).tokens,9);const ev=parseEvents([JSON.stringify({type:'subagent.run.started',ts:T0}),JSON.stringify({type:'tool_execution_start',observedAt:T0+100,toolName:'bash',args:{command:'secret'}}),JSON.stringify({type:'subagent.control',event:{type:'needs_attention',ts:T0+200}}),JSON.stringify({type:'subagent.run.completed',ts:T0+9000,status:'failed',durationMs:9000})].join('\n'));assert.deepEqual(ev.map(e=>[e.type,e.at,e.tool,e.state]),[['subagent.run.started',new Date(T0).toISOString(),null,null],['tool_execution_start',new Date(T0+100).toISOString(),'bash',null],['subagent.control',null,null,null],['subagent.run.completed',new Date(T0+9000).toISOString(),null,'failed']]);assert.ok(!JSON.stringify(ev).includes('secret'));});
test('a status.json that is not a regular file is counted unreadable and never opened',{skip:process.platform==='win32',timeout:8000},async()=>{const tmp=await mkdtemp(join(tmpdir(),'pcc-test-'));try{const root=join(tmp,'pi-subagents-test','async-subagent-runs');await mkdir(join(root,'run-fifo'),{recursive:true});execFileSync('mkfifo',[join(root,'run-fifo','status.json')]);const s=await scan({roots:[root]});assert.equal(s.runs.length,0);assert.equal(s.diagnostics.unreadable,1);assert.equal(s.diagnostics.statusless,0);}finally{await rm(tmp,{recursive:true,force:true})}});

// ---- PCC-008: the listing cap is applied after the pi-subagents-* filter; every cut listing is reported ----
const pad5=n=>String(n).padStart(5,'0');
const range=n=>Array.from({length:n},(_,i)=>i);
const ROOT_NAME=/^pi-subagents-[\w.-]+$/;
async function mkdirMany(paths){for(let i=0;i<paths.length;i+=256)await Promise.all(paths.slice(i,i+256).map(p=>mkdir(p,{recursive:true})));}

test('PCC-008: default discovery finds a pi-subagents-* root that sorts after more than 3000 sibling entries',{timeout:60000},async()=>{
 const tmp=await mkdtemp(join(tmpdir(),'pcc-test-disc-'));
 try{
  // Unrelated real directories that sort before "pi-subagents-…" and exceed the cap.
  await mkdirMany(range(DIR_LISTING_CAP+10).map(i=>join(tmp,'a'+pad5(i))));
  // Near-misses that must never become roots: no suffix, a regular file, and a symlink that is never followed.
  await mkdir(join(tmp,'pi-subagents'));
  await writeFile(join(tmp,'pi-subagents-not-a-directory'),'x');
  await symlink(join(tmp,'a'+pad5(0)),join(tmp,'pi-subagents-link'));
  const root=join(tmp,'pi-subagents-pcc008','async-subagent-runs');
  await mkdir(join(root,'fx-a'),{recursive:true});
  // The unfiltered listing really is cut by the cap (this is the old defect) …
  const all=await listDirs(tmp);
  assert.deepEqual([all.names.length,all.truncated],[DIR_LISTING_CAP,true]);
  assert.ok(all.names.every(n=>n.startsWith('a')),'without the filter the cap hides the match');
  // … while the filtered listing is complete: the match is found although it sorts after the cap.
  const filtered=await listDirs(tmp,ROOT_NAME);
  assert.deepEqual([filtered.names,filtered.truncated],[['pi-subagents-pcc008'],false]);
  assert.deepEqual(await discoverRoots(tmp),[root]);
  assert.deepEqual(await discoverRootsDetailed(tmp),{roots:[root],state:'roots-found',truncated:false});
  const s=await scan({temp:tmp});
  assert.deepEqual([s.diagnostics.roots,s.diagnostics.scanned,s.diagnostics.statusless,s.diagnostics.discovery,s.diagnostics.truncatedListings],[1,1,1,'roots-found',0]);
 }finally{await rm(tmp,{recursive:true,force:true});}
});

test('PCC-008: a listing cut by the cap is reported at the temp level and per run root, by scan() and the indexer, without exposing names',{timeout:60000},async()=>{
 const tmp=await mkdtemp(join(tmpdir(),'pcc-test-trunc-'));
 try{
  // More matching roots than the cap: the temp-level listing itself is cut (the last one is dropped).
  await mkdirMany(range(DIR_LISTING_CAP+1).map(i=>join(tmp,'pi-subagents-c'+pad5(i))));
  // Only the temp-level listing is cut so far: exactly one truncated listing, still roots-found.
  const tempOnly=(await scan({temp:tmp})).diagnostics;
  assert.deepEqual([tempOnly.discovery,tempOnly.truncatedListings,tempOnly.roots],['roots-found',1,DIR_LISTING_CAP]);
  // One root also holds more run directories than the cap.
  const crowded=join(tmp,'pi-subagents-c'+pad5(0),'async-subagent-runs');
  await mkdirMany(range(DIR_LISTING_CAP+1).map(i=>join(crowded,'r'+pad5(i))));
  const found=await discoverRootsDetailed(tmp);
  assert.deepEqual([found.state,found.roots.length,found.truncated],['roots-found',DIR_LISTING_CAP,true]);
  assert.equal(found.roots.at(-1),join(tmp,'pi-subagents-c'+pad5(DIR_LISTING_CAP-1),'async-subagent-runs'));
  assert.deepEqual(await discoverRoots(tmp),found.roots);
  const viaDiscovery={roots:DIR_LISTING_CAP,scanned:DIR_LISTING_CAP,unreadable:0,statusless:DIR_LISTING_CAP,limited:false,discovery:'roots-found',truncatedListings:2};
  const viaRootFlag={roots:1,scanned:DIR_LISTING_CAP,unreadable:0,statusless:DIR_LISTING_CAP,limited:false,discovery:'configured',truncatedListings:1};
  const actualDiscovery=(await scan({temp:tmp})).diagnostics;
  const actualRootFlag=(await scan({roots:[crowded]})).diagnostics;
  assert.deepEqual(actualDiscovery,viaDiscovery);
  assert.deepEqual(actualRootFlag,viaRootFlag);
  assert.deepEqual((await createIndexer({tempDir:tmp,sessionsRoot:null,missionsRoot:null}).update()).diagnostics,viaDiscovery);
  assert.deepEqual((await createIndexer({roots:[crowded],sessionsRoot:null,missionsRoot:null}).update()).diagnostics,viaRootFlag);
  const text=JSON.stringify([actualDiscovery,actualRootFlag]);
  for(const marker of [tmp,'pi-subagents-c','r0'])assert.ok(!text.includes(marker),'diagnostics carry no path or raw directory name');
 }finally{await rm(tmp,{recursive:true,force:true});}
});

test('PCC-008: discovery explains a zero root count: no-roots and temp-unreadable are distinct states',async()=>{
 const tmp=await mkdtemp(join(tmpdir(),'pcc-test-state-'));
 try{
  const empty=join(tmp,'empty');await mkdir(empty);
  const file=join(tmp,'not-a-directory');await writeFile(file,'x');
  const none={roots:[],state:'no-roots',truncated:false},unreadable={roots:[],state:'temp-unreadable',truncated:false};
  assert.deepEqual(await discoverRootsDetailed(empty),none);
  assert.deepEqual(await discoverRootsDetailed(file),unreadable);
  assert.deepEqual(await discoverRootsDetailed(join(tmp,'absent')),unreadable);
  // A symbolic link is never followed: the temp directory itself being a link is unreadable.
  await symlink(empty,join(tmp,'temp-link'));
  assert.deepEqual(await discoverRootsDetailed(join(tmp,'temp-link')),unreadable);
  assert.deepEqual(await listDirs(file),null);
  assert.deepEqual(await listDirs(join(tmp,'absent')),null);
  const zero={roots:0,scanned:0,unreadable:0,statusless:0,limited:false};
  assert.deepEqual((await scan({temp:empty})).diagnostics,{...zero,discovery:'no-roots',truncatedListings:0});
  assert.deepEqual((await scan({temp:join(tmp,'absent')})).diagnostics,{...zero,discovery:'temp-unreadable',truncatedListings:0});
  // An explicit empty root list is still "configured": the temp directory is never listed.
  assert.deepEqual((await scan({roots:[]})).diagnostics,{...zero,discovery:'configured',truncatedListings:0});
 }finally{await rm(tmp,{recursive:true,force:true});}
});
